import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { get } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../dist/src/server.js';

const settings = { goalWeight: 70, targetCalories: 1800, age: 30, height: 175.5, sex: 'male', activity: 1.5, fluctuation: 0.4 };
const legacySettings = { goalWeight: 70, goalDate: '2027-06-01', age: 30, height: 175.5, sex: 'male', activity: 1.5, baseCalories: 1800 };
const weight = { kind: 'weight', value: 80, at: '2024-06-01T08:30', tzOffset: 120, note: 'morgens' };
const meal = { kind: 'calories', value: 500, at: '2024-06-01T12:15' };
async function withServer(action, path = ':memory:') {
  const server = createServer(path);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, method = 'GET', body, headers = {}) => {
    const response = await fetch(base + path, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  try { await action(request, base); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test('empty state, static app, settings validation and security checks', async () => {
  await withServer(async (request, base) => {
    assert.deepEqual((await request('/api/state')).body, { settings: null, measurements: [] });
    assert.equal((await fetch(base)).status, 200);
    assert.equal((await request('/api/settings', 'PUT', settings)).status, 200);
    for (const invalid of [legacySettings, { ...settings, fluctuation: 5 }]) {
      assert.equal((await request('/api/settings', 'PUT', invalid)).status, 400);
    }
    for (const [path, method, body] of [['/api/measurements', 'POST', weight], ['/api/measurements/1', 'PUT', weight], ['/api/measurements/1', 'DELETE'], ['/api/import', 'POST', {}]]) {
      assert.equal((await request(path, method, body, { Origin: 'http://attacker.example' })).status, 403);
    }
    assert.equal((await request('/api/measurements', 'POST', weight, { 'Content-Type': 'text/plain' })).status, 415);
    const invalidJson = await fetch(base + '/api/measurements', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: '{' });
    assert.equal(invalidJson.status, 400);
    assert.equal((await request('/api/entries', 'PUT', { date: '2024-01-01', weight: 80 })).status, 404);
    const hostCode = await new Promise((resolve, reject) => {
      get(base + '/api/state', { headers: { Host: 'unconfigured.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(hostCode, 403);
  });
});

test('same-minute duplicates persist, batches are atomic, edits and deletes use ids', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cutterio-'));
  const path = join(directory, 'state.sqlite');
  let saved;
  try {
    await withServer(async (request) => {
      const first = await request('/api/measurements', 'POST', weight);
      assert.equal(first.status, 201);
      const second = await request('/api/measurements', 'POST', weight);
      assert.equal(second.body.measurements.length, 2);
      assert.notEqual(second.body.measurements[0].id, second.body.measurements[1].id);
      assert.equal(second.body.measurements[0].timeKnown, true);
      assert.equal(second.body.measurements[0].tzOffset, 120);
      assert.ok(Number.isFinite(Date.parse(second.body.measurements[0].createdAt)));
      const batch = await request('/api/measurements', 'POST', { measurements: [weight, meal] });
      assert.equal(batch.status, 201);
      assert.equal(batch.body.measurements.length, 4);
      const invalid = await request('/api/measurements', 'POST', { measurements: [weight, { ...meal, value: -1 }] });
      assert.equal(invalid.status, 400);
      assert.deepEqual((await request('/api/state')).body, batch.body);
      const id = first.body.measurements[0].id;
      const edited = await request(`/api/measurements/${id}`, 'PUT', { kind: 'calories', value: 250, at: '2024-05-01T23:59', note: 'neu' });
      assert.equal(edited.status, 200);
      assert.deepEqual(edited.body.measurements[0], { ...first.body.measurements[0], kind: 'calories', value: 250, at: '2024-05-01T23:59', note: 'neu' });
      assert.equal((await request(`/api/measurements/${id}`, 'PUT', { ...weight, value: 1 })).status, 400);
      assert.equal((await request(`/api/measurements/${id}`, 'DELETE')).status, 200);
      assert.equal((await request(`/api/measurements/${id}`, 'DELETE')).status, 404);
      assert.equal((await request(`/api/measurements/${id}`, 'PUT', weight)).status, 404);
      saved = (await request('/api/state')).body;
    }, path);
    await withServer(async (request) => assert.deepEqual((await request('/api/state')).body, saved), path);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('measurement validation covers dates, ranges, offsets, notes and future tolerance', async () => {
  await withServer(async (request) => {
    const invalid = [null, {}, { ...weight, kind: 'other' }, ...[19.9, 500.1, null, '80'].map((value) => ({ ...weight, value })),
      ...[-1, 15001, 1.5].map((value) => ({ ...meal, value })),
      ...['2024-02-30T12:00', '2024-01-01T24:00', '2024-01-01T12:60', '2024-01-01', '2024-01-01T12:00Z', '9999-12-31T12:00'].map((at) => ({ ...weight, at })),
      ...[-841, 841, 1.5, '60'].map((tzOffset) => ({ ...weight, tzOffset })),
      { ...weight, note: 'x'.repeat(201) }, { ...weight, note: 12 }, { measurements: [] }, { measurements: 'invalid' }];
    for (const body of invalid) {
      const result = await request('/api/measurements', 'POST', body);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(typeof result.body.error, 'string');
    }
    assert.equal((await request('/api/state')).body.measurements.length, 0);
    for (const body of [{ ...weight, value: 20, tzOffset: -840 }, { ...weight, value: 500, tzOffset: 840, note: 'x'.repeat(200) }, { ...meal, value: 0 }, { ...meal, value: 15000 },
      { ...weight, at: new Date(Date.now() + 13 * 3600000).toISOString().slice(0, 16), tzOffset: null }]) {
      assert.equal((await request('/api/measurements', 'POST', body)).status, 201);
    }
    assert.equal((await request('/api/measurements', 'POST', { ...weight, at: new Date(Date.now() + 15 * 3600000).toISOString().slice(0, 16) })).status, 400);
  });
});

test('legacy and v3 imports dedupe by kind/value/at and preserve plans and metadata', async () => {
  await withServer(async (request) => {
    const backup = { settings: legacySettings, entries: [{ date: '2024-06-01', weight: 80, calories: 2000 }, { date: '2024-06-02', weight: 79 }] };
    assert.equal((await request('/api/import', 'POST', { ...backup, entries: [...backup.entries, { date: 'invalid', weight: 80 }] })).status, 400);
    assert.deepEqual((await request('/api/state')).body, { settings: null, measurements: [] });
    const imported = (await request('/api/import', 'POST', backup)).body;
    assert.equal(imported.addedMeasurements, 3);
    assert.equal(imported.addedPlan, true);
    assert.deepEqual(imported.state.settings, { ...settings, fluctuation: null });
    assert.ok(imported.state.measurements.every((m) => !m.timeKnown && m.at.endsWith('T12:00') && m.tzOffset === null));
    assert.equal((await request('/api/import', 'POST', backup)).body.addedMeasurements, 0);
    const exported = (await request('/api/export')).body;
    assert.equal(exported.version, 3);
    assert.deepEqual(exported.measurements, imported.state.measurements);
    const newItem = { ...exported.measurements[0], id: 1, value: 81, timeKnown: true, tzOffset: 60, note: 'übernommen' };
    const restored = await request('/api/import', 'POST', { ...exported, settings, measurements: [...exported.measurements, newItem, newItem] });
    assert.equal(restored.body.addedMeasurements, 1);
    assert.equal(restored.body.addedPlan, false);
    const added = restored.body.state.measurements.find((m) => m.value === 81);
    assert.deepEqual(added, { ...newItem, id: added.id });
    assert.notEqual(added.id, newItem.id);
    const invalid = await request('/api/import', 'POST', { ...exported, measurements: [newItem, { ...newItem, value: -1 }] });
    assert.equal(invalid.status, 400);
    assert.deepEqual((await request('/api/state')).body, restored.body.state);
    assert.equal((await request('/api/import', 'POST', { version: 4, entries: [] })).status, 400);
  });
});

test('CSV exports all columns and quotes commas, newlines and double quotes', async () => {
  await withServer(async (request, base) => {
    const note = 'Frühstück, "groß"\nNotiz';
    const result = await request('/api/measurements', 'POST', { ...weight, note });
    const id = result.body.measurements[0].id;
    const response = await fetch(base + '/api/export.csv');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/csv/);
    assert.match(response.headers.get('content-disposition'), /attachment/);
    assert.equal(await response.text(), `id,kind,value,at,tz_offset,time_known,note\r\n"${id}","weight","80","2024-06-01T08:30","120","1","Frühstück, ""groß""\nNotiz"\r\n`);
  });
});

for (const version of [0, 1, 2]) {
  test(`migrates schema v${version} atomically to v3 and reopening is idempotent`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'cutterio-migration-'));
    const path = join(directory, 'state.sqlite');
    try {
      const db = new DatabaseSync(path);
      db.exec(`CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL);
        CREATE TABLE entries (date TEXT PRIMARY KEY, weight REAL ${version < 2 ? 'NOT NULL' : ', calories INTEGER'});
        PRAGMA user_version = ${version};`);
      if (version < 2) db.exec("INSERT INTO entries VALUES ('2024-01-01', 90.5)");
      else db.exec("INSERT INTO entries VALUES ('2024-01-01', 90.5, 2000), ('2024-01-02', NULL, 0), ('2024-01-03', 90, NULL)");
      db.prepare('INSERT INTO settings VALUES (1, ?)').run(JSON.stringify(version < 2 ? legacySettings : settings));
      db.close();
      let state;
      await withServer(async (request) => {
        state = (await request('/api/state')).body;
        assert.equal(state.measurements.length, version < 2 ? 1 : 4);
        assert.ok(state.measurements.every((m) => !m.timeKnown && m.at.endsWith('T12:00') && m.note === null && m.tzOffset === null));
        assert.deepEqual(state.measurements.map((m) => [m.kind, m.value]), version < 2 ? [['weight', 90.5]] : [['weight', 90.5], ['calories', 2000], ['calories', 0], ['weight', 90]]);
        assert.deepEqual(state.settings, version < 2 ? { ...settings, fluctuation: null } : settings);
      }, path);
      await withServer(async (request) => assert.deepEqual((await request('/api/state')).body, state), path);
      const migrated = new DatabaseSync(path);
      assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 3);
      assert.equal(migrated.prepare("SELECT name FROM sqlite_master WHERE name = 'entries'").get(), undefined);
      migrated.close();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}

test('failed migration rolls back schema, data and version', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cutterio-rollback-'));
  const path = join(directory, 'state.sqlite');
  try {
    const db = new DatabaseSync(path);
    db.exec(`CREATE TABLE settings (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE entries (date TEXT PRIMARY KEY, weight REAL, calories INTEGER);
      INSERT INTO entries VALUES ('2024-01-01', 80, 2000);
      CREATE TABLE measurements_kind_at (id INTEGER);
      PRAGMA user_version = 2;`);
    db.close();
    assert.throws(() => createServer(path));
    const after = new DatabaseSync(path);
    assert.equal(after.prepare('PRAGMA user_version').get().user_version, 2);
    assert.equal(after.prepare('SELECT weight FROM entries').get().weight, 80);
    assert.equal(after.prepare("SELECT name FROM sqlite_master WHERE name = 'measurements'").get(), undefined);
    after.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
