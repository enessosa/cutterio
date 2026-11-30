import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { get } from 'node:http';

const directory = mkdtempSync(join(tmpdir(), 'cutterio-server-'));
const databasePath = join(directory, 'state.sqlite');
const { createServer } = await import('../dist/src/server.js');
let server = createServer(databasePath);
let baseUrl;

async function listen() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
}
const close = () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
before(listen);
after(async () => {
  await close();
  rmSync(directory, { recursive: true, force: true });
});

const origin = () => ({ Origin: baseUrl });
async function json(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

test('returns empty state and serves the app entry point', async () => {
  const { response, body } = await json('/api/state');
  assert.equal(response.status, 200);
  assert.deepEqual(body, { settings: null, entries: [] });
  const page = await fetch(`${baseUrl}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
});

const settings = { goalWeight: 70, goalDate: '2027-06-01', age: 30, height: 175.5, sex: 'male', activity: 1.5, maintenance: null, strategy: 'refeed', baseCalories: 1800, refeedCalories: 2200, refeedDays: [5], customCalories: [1800, 1800, 1800, 1800, 1800, 2200, 1800], horizonWeeks: 16 };

test('validates, saves, and exports settings and entries', async () => {
  let result = await json('/api/settings', { method: 'PUT', headers: { ...origin(), 'Content-Type': 'application/json' }, body: JSON.stringify(settings) });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.settings, settings);
  result = await json('/api/entries', { method: 'PUT', headers: { ...origin(), 'Content-Type': 'application/json' }, body: JSON.stringify({ date: '2026-03-10', weight: 82.4 }) });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.entries, [{ date: '2026-03-10', weight: 82.4 }]);
  result = await json('/api/entries', { method: 'PUT', headers: { ...origin(), 'Content-Type': 'application/json' }, body: JSON.stringify({ date: '2026-03-10', weight: 81.9 }) });
  assert.deepEqual(result.body.entries, [{ date: '2026-03-10', weight: 81.9 }]);
  const exported = await fetch(`${baseUrl}/api/export`);
  assert.match(exported.headers.get('content-disposition'), /attachment/);
  assert.deepEqual(await exported.json(), result.body);
  await close();
  server = createServer(databasePath);
  await listen();
  assert.deepEqual((await json('/api/state')).body, result.body);
});

test('rejects invalid values and cross-origin writes, then deletes an entry', async () => {
  let result = await json('/api/entries', { method: 'PUT', headers: { ...origin(), 'Content-Type': 'application/json' }, body: JSON.stringify({ date: '2026-02-30', weight: 90 }) });
  assert.equal(result.response.status, 400);
  assert.equal(typeof result.body.error, 'string');
  result = await json('/api/entries', { method: 'PUT', headers: { ...origin(), 'Content-Type': 'application/json' }, body: JSON.stringify({ date: '9999-12-31', weight: 90 }) });
  assert.equal(result.response.status, 400);
  result = await json('/api/settings', { method: 'PUT', headers: { Origin: 'http://attacker.example', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(result.response.status, 403);
  result = await json('/api/entries/2026-03-10', { method: 'DELETE', headers: origin() });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.entries, []);
});

test('rejects unconfigured Host headers', async () => {
  const code = await new Promise((resolve, reject) => {
    get(`${baseUrl}/api/state`, { headers: { Host: 'unconfigured.example' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(code, 403);
});


test('restores valid backups atomically and preserves existing dates and plans', async () => {
  const restore = createServer(':memory:');
  await new Promise((resolve) => restore.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${restore.address().port}`;
  const upload = (state, from = origin) => fetch(`${origin}/api/import`, {
    method: 'POST', headers: { Origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(state),
  });
  const first = { date: '2024-06-01', weight: 80 };
  const second = { date: '2024-06-02', weight: 79.5 };
  try {
    assert.equal((await upload({ settings, entries: [first] }, 'http://example.test')).status, 403);
    const invalid = await upload({ settings, entries: [first, { ...second, weight: -1 }] });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await (await fetch(`${origin}/api/state`)).json(), { entries: [], settings: null });

    const firstImport = await upload({ settings, entries: [first] });
    assert.equal(firstImport.status, 200);
    assert.deepEqual(await firstImport.json(), { state: { settings, entries: [first] }, addedEntries: 1, addedPlan: true });

    const conflicting = { settings: { ...settings, goalWeight: 60 }, entries: [{ ...first, weight: 77 }, second] };
    const merged = await upload(conflicting);
    assert.equal(merged.status, 200);
    assert.deepEqual(await merged.json(), { state: { settings, entries: [first, second] }, addedEntries: 1, addedPlan: false });
    assert.equal((await (await upload(conflicting)).json()).addedEntries, 0);
  } finally {
    await new Promise((resolve, reject) => restore.close((error) => error ? reject(error) : resolve()));
  }
});
