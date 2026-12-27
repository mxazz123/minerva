// Offline tests: nothing here reaches the network, so the MeowDB politeness rules
// (one request every 10 seconds, one at a time, the same address for the same question,
// stop on a 429 or 403) are checked against a fake fetch that counts what it was asked.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMeowdbSnapshot, parseMeowdbFeed, meowdbFeedUrl } from '../source/meowdb.mjs';
import { parsePriceSnapshot } from '../source/snapshot.mjs';
import { toMarketImport } from '../minerva-import.mjs';

const FIXTURES = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures');
const read = async file => JSON.parse(await readFile(join(FIXTURES, file), 'utf8'));

// A machine-feed answer of the shape this endpoint has returned for a machine reader.
const MACHINE = {
  meta: {
    endpoint: '/msclassic/api/free-market/prices',
    world: 'Windia',
    sourceUrl: 'https://meowdb.com/msclassic/free-market',
    generatedAt: '2026-11-29T10:44:21.432Z',
    perItemCostMs: 1000,
    cacheStale: false,
    nextCheckAfterSeconds: 60,
    limit: 1000,
    budgetRemaining: 300,
    attributionRequired: true,
    credit: 'NiaDB',
    linkedFrom: 'https://meowdb.com/msclassic/free-market',
  },
  items: [
    { itemId: '2000001', iconKey: '2000001', name: 'Orange Potion', observed: '2026-11-29T10:44:02.108Z', price: 1139, ask: 1130, bid: 115, sold: 1714, shops: 2370 },
    { itemId: '4010001', iconKey: '4010001', name: 'Iron Ore', observed: '2026-11-29T10:43:58.006Z', price: 1300, ask: 1280, bid: 260, sold: 17948, shops: 2312 },
  ],
};

test('the machine feed becomes a snapshot the importer already understands', () => {
  const snapshot = parseMeowdbFeed(MACHINE, { world: 'Windia', observedAt: '2026-11-29T10:44:30+00:00' });
  assert.equal(snapshot.source, 'niadb');
  assert.equal(snapshot.observedAt, MACHINE.meta.generatedAt);
  assert.deepEqual(snapshot.items, [
    { gameItemId: '2000001', usualPrice: 1139, lowestAsk: 1130, observedAt: '2026-11-29T10:44:02.108Z' },
    { gameItemId: '4010001', usualPrice: 1300, lowestAsk: 1280, observedAt: '2026-11-29T10:43:58.006Z' },
  ]);
  assert.equal(snapshot.attribution.credit, 'NiaDB');

  const now = Date.parse('2026-11-29T10:45:00Z');
  const imported = toMarketImport(parsePriceSnapshot(snapshot, 'niadb', 'Windia', now));
  assert.deepEqual(imported.lines.map(line => line.id), ['niadb:windia:lowest-ask', 'niadb:windia:usual-price']);
  assert.deepEqual(imported.lines[1].prices['02000001'], { mesos: 1139, setAtUnixMs: Date.parse('2026-11-29T10:44:02.108Z') });
});

test('the page payload answers the same question for both worlds', async () => {
  const windia = parseMeowdbFeed(await read('hub-windia.json'), { world: 'Windia', observedAt: '2026-11-29T11:00:00Z' });
  const zenith = parseMeowdbFeed(await read('hub-zenith.json'), { world: 'Zenith', observedAt: '2026-11-29T11:00:00Z' });
  assert.ok(windia.items.length > 1 && zenith.items.length > 1);
  assert.ok(windia.items.some(item => item.lowestAsk !== undefined));
  // Zenith rows carry the usual price only, so the lowest-ask line has nothing to write.
  assert.ok(zenith.items.every(item => item.lowestAsk === undefined && item.usualPrice > 0));

  const now = Date.parse('2026-11-29T11:05:00Z');
  assert.deepEqual(toMarketImport(parsePriceSnapshot(zenith, 'niadb', 'Zenith', now)).lines.map(l => l.id), ['niadb:zenith:usual-price']);
});

test('the store answers repeat questions, and the version probe decides a full read', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'minerva-cache-test-'));
  const base = Date.parse('2026-11-29T11:00:00Z');
  let clock = base;
  const now = () => clock;
  const slept = [];
  const sleepImpl = async ms => { slept.push(ms); };
  const calls = [];
  let version = 'v1';
  const fetchImpl = async url => {
    calls.push(url.endsWith('/version') ? 'probe' : 'prices');
    return url.endsWith('/version') ? response({ version }, version) : response(MACHINE, version);
  };
  const run = maxAgeMs => loadMeowdbSnapshot({
    world: 'Windia', contact: 'you@example.com', approved: true, cacheDir, fetchImpl, sleepImpl, now, maxAgeMs,
  });

  await run(60_000);
  assert.deepEqual(calls, ['prices'], 'an unknown answer is asked once');

  clock = base + 1_000;
  await run(60_000);
  assert.deepEqual(calls, ['prices'], 'the same question inside the window is answered from the store');

  clock = base + 10_000;
  await run(0);
  assert.deepEqual(calls, ['prices', 'probe'], 'past the window only the small version probe is asked');
  assert.deepEqual(slept, [], 'the probe was already past its turn');

  clock = base + 15_000;
  version = 'v2';
  await run(0);
  assert.deepEqual(calls, ['prices', 'probe', 'probe', 'prices'], 'a changed version earns a full read');
  assert.deepEqual(slept, [5_000, 10_000], 'requests keep one full 10 second step between them');
  await rm(cacheDir, { recursive: true, force: true });
});

test('a 429 or 403 stops the tool instead of retrying', async () => {
  for (const status of [429, 403]) {
    const calls = [];
    await assert.rejects(
      () => loadMeowdbSnapshot({
        world: 'Windia', contact: 'you@example.com', approved: true,
        fetchImpl: url => { calls.push(url); return response({ error: 'nope' }, null, status); },
      }),
      /stop and not retry/,
    );
    assert.equal(calls.length, 1, `HTTP ${status} must not be retried`);
  }
});

test('a server-side failure is asked once more, after waiting for its turn', async () => {
  let calls = 0;
  const slept = [];
  const snapshot = await loadMeowdbSnapshot({
    world: 'Windia', contact: 'you@example.com', approved: true,
    now: () => Date.parse(MACHINE.meta.generatedAt),
    fetchImpl: () => {
      calls += 1;
      return calls === 1 ? response({ error: 'busy' }, null, 503) : response(MACHINE);
    },
    sleepImpl: ms => { slept.push(ms); return Promise.resolve(); },
  });
  assert.equal(calls, 2);
  assert.deepEqual(slept, [10_000], 'the retry waits out the 10 second rhythm before asking again');
  assert.equal(snapshot.items.size, 2);
});

test('nothing is requested before MeowDB has approved the tool', async () => {
  const calls = [];
  await assert.rejects(
    () => loadMeowdbSnapshot({ world: 'Windia', contact: 'you@example.com', fetchImpl: url => { calls.push(url); return response(MACHINE); } }),
    /has not approved/,
  );
  assert.equal(calls.length, 0);
});

test('Windia and Zenith cannot overlap when they share a request directory', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'minerva-network-lock-'));
  let started;
  let finish;
  const inFlight = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { finish = resolve; });
  let calls = 0;
  const run = world => loadMeowdbSnapshot({
    world, contact: 'you@example.com', approved: true, cacheDir,
    now: () => Date.parse('2026-11-29T11:00:00Z'),
    fetchImpl: async () => {
      calls += 1;
      started();
      await blocked;
      return response(MACHINE);
    },
  });
  const first = run('Windia');
  try {
    await inFlight;
    await assert.rejects(run('Zenith'), /request is already in progress/);
    assert.equal(calls, 1);
  } finally {
    finish();
    await first;
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test('the address for a question never changes', () => {
  assert.equal(meowdbFeedUrl('Windia'), 'https://meowdb.com/msclassic/api/free-market/prices');
  assert.equal(meowdbFeedUrl('zenith'), 'https://meowdb.com/msclassic/api/free-market/prices?world=zenith');
  assert.throws(() => meowdbFeedUrl('Shona'), /only as Windia or Zenith/);
});

function response(value, version = null, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: name => name.toLowerCase() === 'content-type'
        ? 'application/json'
        : name.toLowerCase() === 'x-fm-snapshot-version' ? version : null,
    },
    text: async () => JSON.stringify(value),
    body: null,
  };
}
