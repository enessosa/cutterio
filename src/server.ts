import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { Entry, ImportResult, Measurement, Settings, State } from './types.js';

const root = process.cwd();
const dbFile = process.env.CUTTERIO_DB ?? resolve(root, 'data/cutterio.sqlite');
const port = Number(process.env.PORT ?? 2445);
const host = process.env.HOST ?? '127.0.0.1';
const maxBodyBytes = 32 * 1024;
const allowedHosts = new Set([
  'localhost', '127.0.0.1', '[::1]',
  ...(process.env.CUTTERIO_ALLOWED_HOSTS ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean),
]);

const legacyKeys = ['goalWeight', 'age', 'height', 'sex', 'activity', 'baseCalories'];

function openDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  const version = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  if (version > 3) { db.close(); throw new Error('Datenbankversion wird nicht unterstützt.'); }
  if (version < 3) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)');
      if (version < 2) {
        db.exec(`CREATE TABLE entries_v2 (date TEXT PRIMARY KEY, weight REAL, calories INTEGER,
          CHECK (weight IS NOT NULL OR calories IS NOT NULL));`);
        const existing = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'entries'").get();
        if (existing) db.exec('INSERT INTO entries_v2 (date, weight) SELECT date, weight FROM entries; DROP TABLE entries;');
        db.exec('ALTER TABLE entries_v2 RENAME TO entries');
        const row = db.prepare('SELECT value FROM settings WHERE id = 1').get() as { value: string } | undefined;
        if (row) {
          const settings = normalizeSettings(JSON.parse(row.value));
          if (settings) db.prepare('UPDATE settings SET value = ? WHERE id = 1').run(JSON.stringify(settings));
          else db.exec('DELETE FROM settings');
        }
      }
      db.exec(`CREATE TABLE measurements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('weight','calories')),
        value REAL NOT NULL,
        at TEXT NOT NULL,
        tz_offset INTEGER,
        time_known INTEGER NOT NULL DEFAULT 1 CHECK (time_known IN (0, 1)),
        created_at TEXT NOT NULL,
        note TEXT CHECK (note IS NULL OR length(note) <= 200)
      );
      CREATE INDEX measurements_kind_at ON measurements (kind, at);`);
      const createdAt = new Date().toISOString();
      for (const kind of ['weight', 'calories']) {
        db.prepare(`INSERT INTO measurements (kind, value, at, time_known, created_at)
          SELECT ?, ${kind}, date || 'T12:00', 0, ? FROM entries WHERE ${kind} IS NOT NULL ORDER BY date`).run(kind, createdAt);
      }
      db.exec('DROP TABLE entries; PRAGMA user_version = 3; COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK');
      db.close();
      throw error;
    }
  }
  return db;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function integer(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
}
function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1900 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
function validateSettings(value: unknown): value is Settings {
  if (!isRecord(value)) return false;
  const { goalWeight, targetCalories, age, height, sex, activity, fluctuation } = value;
  return Object.keys(value).length === 7 && (fluctuation === null || inRange(fluctuation, 0, 3)) && inRange(goalWeight, 20, 500) && integer(targetCalories, 800, 10000) &&
    integer(age, 18, 120) && inRange(height, 100, 250) && (sex === 'female' || sex === 'male') && inRange(activity, 1, 3);
}
/** Accept current settings and older formats (0.1 calorie strategies, 0.2 without fluctuation). */
function normalizeSettings(value: unknown): Settings | null {
  if (validateSettings(value)) return value;
  if (!isRecord(value)) return null;
  if (!('fluctuation' in value) && !('baseCalories' in value)) {
    const settings = { ...value, fluctuation: null };
    return validateSettings(settings) ? settings : null;
  }
  if (!legacyKeys.every((key) => key in value)) return null;
  const { goalWeight, age, height, sex, activity, baseCalories } = value;
  const settings = { goalWeight, targetCalories: baseCalories, age, height, sex, activity, fluctuation: null };
  return validateSettings(settings) ? settings : null;
}
function latestLocalDay(): string {
  return new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
/** Accept current entries and weight-only entries of version 0.1. */
function normalizeEntry(value: unknown): Entry | null {
  if (!isRecord(value) || !validDate(value.date) || value.date > latestLocalDay()) return null;
  const weight = value.weight ?? null;
  const calories = value.calories ?? null;
  if (weight === null && calories === null) return null;
  if (weight !== null && !inRange(weight, 20, 500)) return null;
  if (calories !== null && !integer(calories, 0, 15000)) return null;
  return { date: value.date, weight, calories };
}
type NewMeasurement = Omit<Measurement, 'id'>;

function normalizeMeasurement(value: unknown, importing = false): NewMeasurement | null {
  if (!isRecord(value)) return null;
  const { kind, at, note = null, tzOffset = null } = value;
  if (kind !== 'weight' && kind !== 'calories') return null;
  if (kind === 'weight' ? !inRange(value.value, 20, 500) : !integer(value.value, 0, 15000)) return null;
  if (typeof at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at) || !validDate(at.slice(0, 10))) return null;
  if (Number(at.slice(11, 13)) > 23 || Number(at.slice(14)) > 59 || Date.parse(at + ':00Z') > Date.now() + 14 * 3600000) return null;
  if (tzOffset !== null && !integer(tzOffset, -840, 840)) return null;
  if (note !== null && (typeof note !== 'string' || note.length > 200)) return null;
  if (importing && typeof value.timeKnown !== 'boolean') return null;
  if (importing && (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)))) return null;
  return { kind, value: value.value as number, at, tzOffset, note,
    timeKnown: importing ? value.timeKnown as boolean : true,
    createdAt: importing ? value.createdAt as string : new Date().toISOString() };
}
function getState(database: DatabaseSync): State {
  const row = database.prepare('SELECT value FROM settings WHERE id = 1').get() as { value: string } | undefined;
  const measurements: Measurement[] = database.prepare('SELECT * FROM measurements ORDER BY at, id').all()
    .map((row) => ({ id: Number(row.id), kind: row.kind as Measurement['kind'], value: Number(row.value),
      at: String(row.at), tzOffset: row.tz_offset === null ? null : Number(row.tz_offset),
      timeKnown: row.time_known === 1, note: row.note === null ? null : String(row.note), createdAt: String(row.created_at) }));
  return { settings: row ? normalizeSettings(JSON.parse(row.value)) : null, measurements };
}
interface Backup { settings: Settings | null; measurements: NewMeasurement[] }
function normalizeBackup(value: unknown): Backup | null {
  if (!isRecord(value)) return null;
  const settings = value.settings == null ? null : normalizeSettings(value.settings);
  if (value.settings != null && !settings) return null;
  if (value.version === 3 && Array.isArray(value.measurements)) {
    const measurements = value.measurements.map((item) => normalizeMeasurement(item, true));
    if (measurements.some((item) => item === null)) return null;
    return { settings, measurements: measurements as NewMeasurement[] };
  }
  if (value.version !== undefined && !['0.1', '0.2', '0.1.0', '0.2.0', 1, 2].includes(value.version as string | number)) return null;
  if (!Array.isArray(value.entries)) return null;
  const entries = value.entries.map(normalizeEntry);
  if (entries.some((entry) => entry === null)) return null;
  const measurements: NewMeasurement[] = [];
  for (const entry of entries as Entry[]) {
    for (const kind of ['weight', 'calories'] as const) {
      const amount = entry[kind];
      if (amount !== null) measurements.push({ kind, value: amount, at: entry.date + 'T12:00',
        tzOffset: null, timeKnown: false, note: null, createdAt: new Date().toISOString() });
    }
  }
  return { settings, measurements };
}
function insertMeasurement(database: DatabaseSync, item: NewMeasurement): void {
  database.prepare(`INSERT INTO measurements (kind, value, at, tz_offset, time_known, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(item.kind, item.value, item.at, item.tzOffset, Number(item.timeKnown), item.note, item.createdAt);
}
function transaction<T>(database: DatabaseSync, action: () => T): T {
  database.exec('BEGIN IMMEDIATE');
  try { const result = action(); database.exec('COMMIT'); return result; }
  catch (error) { database.exec('ROLLBACK'); throw error; }
}
function restoreBackup(database: DatabaseSync, backup: Backup): ImportResult {
  return transaction(database, () => {
    let addedMeasurements = 0;
    const exists = database.prepare('SELECT id FROM measurements WHERE kind = ? AND value = ? AND at = ?');
    for (const item of backup.measurements) {
      if (exists.get(item.kind, item.value, item.at)) continue;
      insertMeasurement(database, item);
      addedMeasurements += 1;
    }
    const addedPlan = backup.settings !== null && Number(database.prepare(
      'INSERT INTO settings (id, value) VALUES (1, ?) ON CONFLICT(id) DO NOTHING',
    ).run(JSON.stringify(backup.settings)).changes) > 0;
    return { state: getState(database), addedMeasurements, addedPlan };
  });
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
function fail(res: ServerResponse, status: number, message: string): void { sendJson(res, status, { error: message }); }
async function readJson(req: IncomingMessage, maxBytes = maxBodyBytes): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += data.length;
    if (bytes > maxBytes) {
      req.resume();
      throw new Error('Die Anfrage ist zu groß.');
    }
    chunks.push(data);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw new Error('Ungültiges JSON.'); }
}
function requestOrigin(req: IncomingMessage): string | null {
  const value = req.headers.host;
  if (!value || /[^a-zA-Z0-9.:[\]-]/.test(value)) return null;
  try {
    const url = new URL(`http://${value}`);
    return allowedHosts.has(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}
const staticFiles: Record<string, [string, string]> = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['public/styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['dist/src/app.js', 'text/javascript; charset=utf-8'],
  '/model.js': ['dist/src/model.js', 'text/javascript; charset=utf-8'],
  '/chart.js': ['dist/src/chart.js', 'text/javascript; charset=utf-8'],
};

export function createServer(databasePath = dbFile) {
  const database = openDatabase(databasePath);
  const server = createHttpServer((req, res) => {
    void handleRequest(req, res, database).catch((error: unknown) => {
      console.error(error);
      if (res.headersSent) res.destroy();
      else fail(res, 500, 'Die Anfrage konnte nicht verarbeitet werden.');
    });
  });
  server.once('close', () => database.close());
  return server;
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, database: DatabaseSync) {
  const origin = requestOrigin(req);
  if (!origin) return fail(res, 403, 'Ungültiger Host.');
  const target = req.url ?? '/';
  if (!target.startsWith('/') || target.startsWith('//')) return fail(res, 400, 'Ungültige Anfrage.');
  const url = new URL(origin + target);
  if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, getState(database));
  if (req.method === 'GET' && url.pathname === '/api/export') {
    const body = JSON.stringify({ version: 3, ...getState(database) }, null, 2);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="cutterio-export.json"', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(body);
  }
  if (req.method === 'GET' && url.pathname === '/api/export.csv') {
    const cell = (value: string | number | null) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const rows = getState(database).measurements.map((m) =>
      [m.id, m.kind, m.value, m.at, m.tzOffset, Number(m.timeKnown), m.note].map(cell).join(','));
    const body = 'id,kind,value,at,tz_offset,time_known,note\r\n' + rows.join('\r\n') + '\r\n';
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="cutterio-export.csv"',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(body);
  }
  if (req.method === 'PUT' || req.method === 'POST' || req.method === 'DELETE') {
    if (req.headers.origin !== origin) return fail(res, 403, 'Änderungen sind nur von dieser Seite erlaubt.');
    if (req.method !== 'DELETE' && req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return fail(res, 415, 'Bitte JSON senden.');
  }
  if (req.method === 'POST' && url.pathname === '/api/import') {
    let value: unknown;
    try { value = await readJson(req, 5 * 1024 * 1024); } catch (error) { return fail(res, 400, error instanceof Error ? error.message : 'Ungültige Anfrage.'); }
    const backup = normalizeBackup(value);
    if (!backup) return fail(res, 400, 'Die Datei ist kein gültiger Cutterio-Export.');
    return sendJson(res, 200, restoreBackup(database, backup));
  }
  if (req.method === 'PUT' && url.pathname === '/api/settings') {
    let value: unknown;
    try { value = await readJson(req); } catch (error) { return fail(res, 400, error instanceof Error ? error.message : 'Ungültige Anfrage.'); }
    if (!validateSettings(value)) return fail(res, 400, 'Einstellungen sind ungültig.');
    database.prepare('INSERT INTO settings (id, value) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value').run(JSON.stringify(value));
    return sendJson(res, 200, getState(database));
  }
  if (req.method === 'POST' && url.pathname === '/api/measurements') {
    let value: unknown;
    try { value = await readJson(req); } catch (error) { return fail(res, 400, error instanceof Error ? error.message : 'Ungültige Anfrage.'); }
    const batch = isRecord(value) && 'measurements' in value ? value.measurements : [value];
    if (!Array.isArray(batch) || batch.length < 1 || batch.length > 2) return fail(res, 400, 'Bitte eine oder zwei Messungen senden.');
    const items = batch.map((item) => normalizeMeasurement(item));
    if (items.some((item) => item === null)) return fail(res, 400, 'Messung ist ungültig: Gewicht 20–500 kg, Kalorien ganzzahlig 0–15.000, gültige Uhrzeit, Zeitzone und Notiz (max. 200 Zeichen) erforderlich.');
    transaction(database, () => { for (const item of items as NewMeasurement[]) insertMeasurement(database, item); });
    return sendJson(res, 201, getState(database));
  }
  const match = url.pathname.match(/^\/api\/measurements\/([1-9]\d*)$/);
  if (match && (req.method === 'PUT' || req.method === 'DELETE')) {
    const id = Number(match[1]);
    const existing = getState(database).measurements.find((item) => item.id === id);
    if (!Number.isSafeInteger(id) || !existing) return fail(res, 404, 'Messung nicht gefunden.');
    if (req.method === 'DELETE') database.prepare('DELETE FROM measurements WHERE id = ?').run(id);
    else {
      let value: unknown;
      try { value = await readJson(req); } catch (error) { return fail(res, 400, error instanceof Error ? error.message : 'Ungültige Anfrage.'); }
      const item = normalizeMeasurement(isRecord(value) ? { ...value, tzOffset: value.tzOffset === undefined ? existing.tzOffset : value.tzOffset,
        note: value.note === undefined ? existing.note : value.note } : value);
      if (!item) return fail(res, 400, 'Messung ist ungültig.');
      database.prepare('UPDATE measurements SET kind = ?, value = ?, at = ?, tz_offset = ?, note = ?, time_known = ? WHERE id = ?')
        .run(item.kind, item.value, item.at, item.tzOffset, item.note, Number(existing.timeKnown || item.at !== existing.at), id);
    }
    return sendJson(res, 200, getState(database));
  }
  const asset = staticFiles[url.pathname];
  if (req.method === 'GET' && asset) {
    const [relative, type] = asset;
    const body = await readFile(resolve(root, relative));
    res.writeHead(200, {
      'Content-Type': type,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Cache-Control': 'no-cache',
    });
    return res.end(body);
  }
  return fail(res, 404, 'Nicht gefunden.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createServer();
  server.listen(port, host, () => console.log(`Cutterio läuft unter http://${host}:${port}`));
}
