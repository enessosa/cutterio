import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { Entry, ImportResult, Settings, State } from './types.js';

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
  if (version > 2) throw new Error('Datenbankversion wird nicht unterstützt.');
  if (version < 2) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL);
        CREATE TABLE entries_v2 (
          date TEXT PRIMARY KEY,
          weight REAL,
          calories INTEGER,
          CHECK (weight IS NOT NULL OR calories IS NOT NULL)
        );`);
      if (version === 1) {
        db.exec('INSERT INTO entries_v2 (date, weight) SELECT date, weight FROM entries; DROP TABLE entries;');
        const row = db.prepare('SELECT value FROM settings WHERE id = 1').get() as { value: string } | undefined;
        if (row) {
          const settings = normalizeSettings(JSON.parse(row.value));
          if (settings) db.prepare('UPDATE settings SET value = ? WHERE id = 1').run(JSON.stringify(settings));
          else db.exec('DELETE FROM settings');
        }
      }
      db.exec('ALTER TABLE entries_v2 RENAME TO entries; PRAGMA user_version = 2; COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK');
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
function getState(database: DatabaseSync): State {
  const row = database.prepare('SELECT value FROM settings WHERE id = 1').get() as { value: string } | undefined;
  const entries = database.prepare('SELECT date, weight, calories FROM entries ORDER BY date ASC').all()
    .map(({ date, weight, calories }) => ({
      date: String(date),
      weight: weight === null ? null : Number(weight),
      calories: calories === null ? null : Number(calories),
    }));
  return { settings: row ? normalizeSettings(JSON.parse(row.value)) : null, entries };
}
function normalizeBackup(value: unknown): State | null {
  if (!isRecord(value) || !Array.isArray(value.entries)) return null;
  const settings = value.settings === null || value.settings === undefined ? null : normalizeSettings(value.settings);
  if (value.settings && !settings) return null;
  const entries = value.entries.map(normalizeEntry);
  if (entries.some((entry) => entry === null)) return null;
  const valid = entries as Entry[];
  if (new Set(valid.map((entry) => entry.date)).size !== valid.length) return null;
  return { settings, entries: valid };
}

function restoreBackup(database: DatabaseSync, backup: State): ImportResult {
  database.exec('BEGIN IMMEDIATE');
  try {
    // Fill only what is missing: existing values always win.
    const insert = database.prepare(`INSERT INTO entries (date, weight, calories) VALUES (?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET
        weight = COALESCE(entries.weight, excluded.weight),
        calories = COALESCE(entries.calories, excluded.calories)
      WHERE (entries.weight IS NULL AND excluded.weight IS NOT NULL)
         OR (entries.calories IS NULL AND excluded.calories IS NOT NULL)`);
    let addedEntries = 0;
    for (const entry of backup.entries) addedEntries += Number(insert.run(entry.date, entry.weight, entry.calories).changes);
    const addedPlan = backup.settings !== null && Number(database.prepare(
      'INSERT INTO settings (id, value) VALUES (1, ?) ON CONFLICT(id) DO NOTHING',
    ).run(JSON.stringify(backup.settings)).changes) > 0;
    const state = getState(database);
    database.exec('COMMIT');
    return { state, addedEntries, addedPlan };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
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
    const body = JSON.stringify(getState(database), null, 2);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="cutterio-export.json"', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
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
  if (req.method === 'PUT' && url.pathname === '/api/entries') {
    let value: unknown;
    try { value = await readJson(req); } catch (error) { return fail(res, 400, error instanceof Error ? error.message : 'Ungültige Anfrage.'); }
    const entry = normalizeEntry(value);
    if (!entry) return fail(res, 400, 'Eintrag ist ungültig: Datum nicht in der Zukunft, Gewicht 20–500 kg oder Kalorien 0–15.000.');
    database.prepare(`INSERT INTO entries (date, weight, calories) VALUES (?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET weight = excluded.weight, calories = excluded.calories`).run(entry.date, entry.weight, entry.calories);
    return sendJson(res, 200, getState(database));
  }
  const editMatch = req.method === 'PUT' && url.pathname.match(/^\/api\/entries\/(\d{4}-\d{2}-\d{2})$/);
  if (editMatch) {
    if (!validDate(editMatch[1])) return fail(res, 400, 'Datum ist ungültig.');
    let value: unknown;
    try { value = await readJson(req); } catch (error) { return fail(res, 400, error instanceof Error ? error.message : 'Ungültige Anfrage.'); }
    const entry = normalizeEntry(value);
    if (!entry) return fail(res, 400, 'Eintrag ist ungültig: Datum nicht in der Zukunft, Gewicht 20–500 kg oder Kalorien 0–15.000.');
    database.exec('BEGIN IMMEDIATE');
    try {
      const sourceDate = editMatch[1];
      const source = database.prepare('SELECT date FROM entries WHERE date = ?').get(sourceDate);
      if (!source) {
        database.exec('ROLLBACK');
        return fail(res, 404, 'Der zu bearbeitende Eintrag wurde nicht gefunden.');
      }
      if (entry.date !== sourceDate && database.prepare('SELECT date FROM entries WHERE date = ?').get(entry.date)) {
        database.exec('ROLLBACK');
        return fail(res, 409, 'Für das gewählte Datum gibt es bereits einen Eintrag.');
      }
      if (entry.date === sourceDate) {
        database.prepare('UPDATE entries SET weight = ?, calories = ? WHERE date = ?').run(entry.weight, entry.calories, sourceDate);
      } else {
        database.prepare('INSERT INTO entries (date, weight, calories) VALUES (?, ?, ?)').run(entry.date, entry.weight, entry.calories);
        database.prepare('DELETE FROM entries WHERE date = ?').run(sourceDate);
      }
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
    return sendJson(res, 200, getState(database));
  }
  const deleteMatch = req.method === 'DELETE' && url.pathname.match(/^\/api\/entries\/(\d{4}-\d{2}-\d{2})$/);
  if (deleteMatch) {
    if (!validDate(deleteMatch[1])) return fail(res, 400, 'Datum ist ungültig.');
    database.prepare('DELETE FROM entries WHERE date = ?').run(deleteMatch[1]);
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
