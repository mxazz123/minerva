// The file path the README documents, checked offline so the import wiring cannot drift.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPriceSnapshot } from '../source/price-feed.mjs';
import { queueMarketImport, toMarketImport } from '../minerva-import.mjs';

const FIXTURES = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures');

test('a hand-written snapshot still reaches Minerva in the same shape', async () => {
  const snapshot = await loadPriceSnapshot({
    snapshotFile: join(FIXTURES, 'snapshot-sample.json'),
    source: 'niadb',
    world: 'Windia',
    now: () => Date.parse('2026-11-29T07:00:00Z'),
  });
  const imported = toMarketImport(snapshot);
  assert.deepEqual(imported.lines.map(line => line.id), ['niadb:windia:lowest-ask', 'niadb:windia:usual-price']);
  assert.deepEqual(imported.lines[0].prices, { '02043102': { mesos: 1000, setAtUnixMs: Date.parse('2026-11-29T06:58:03Z') } });

  const folder = await mkdtemp(join(tmpdir(), 'minerva-import-test-'));
  const queued = await queueMarketImport(folder, imported);
  assert.deepEqual(JSON.parse(await readFile(queued, 'utf8')), imported);
  await rm(folder, { recursive: true, force: true });
});
