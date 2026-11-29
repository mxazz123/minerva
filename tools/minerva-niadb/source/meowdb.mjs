// MeowDB (now NiaDB) source module: the one place that talks to MeowDB's price endpoint.
//
//   GET https://meowdb.com/msclassic/api/free-market/prices                 Windia
//   GET https://meowdb.com/msclassic/api/free-market/prices?world=zenith    Zenith
//   GET https://meowdb.com/msclassic/api/free-market/prices/version         cache probe
//
// One request returns the prices for a whole world, so a run costs one request. MeowDB asks
// tools to get permission first (https://meowdb.com/reuse#ask). Approved tools keep to
// https://meowdb.com/reuse#tool-rules: one request every 10 seconds, one at a time, the
// tool's name and a contact in the User-Agent, the same address for the same question, and
// stop on a 429 or 403. Those rules are enforced here instead of left to the operator.
//
// Both shapes the endpoint is known to answer are read: the machine projection
// ({ meta: {...}, items: [{ itemId, iconKey, observed, price, ask, bid, sold, shops }] })
// and the payload the Site's own pages use ({ table: { rows: [{ iconKey, price, ask, ... }] },
// boards: {...}, ... }). Windia rows carry ask; Zenith rows carry the usual price only, so a
// Zenith read fills one price line and leaves the other alone.

import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fetchJson } from './http.mjs';
import { parsePriceSnapshot } from './snapshot.mjs';

export const MEOWDB_FEED_URL = 'https://meowdb.com/msclassic/api/free-market/prices';
export const MEOWDB_VERSION_URL = `${MEOWDB_FEED_URL}/version`;
export const MEOWDB_CREDIT = { name: 'NiaDB', link: 'https://meowdb.com/msclassic/free-market' };
export const MEOWDB_PERMISSION = { email: 'contact@meowdb.com', page: 'https://meowdb.com/reuse' };
export const MEOWDB_MIN_INTERVAL_MS = 10_000;
export const MEOWDB_DEFAULT_MAX_AGE_MS = 10 * 60_000;

const PRICE_FIELDS = [
  ['usualPrice', ['price', 'usual']],
  ['lowestAsk', ['ask', 'lowestAsk']],
];

// The single interface: give it a world and a contact, get a validated snapshot back.
// Nothing is sent until MeowDB has approved the tool (pass approved once that is settled);
// until then a stored answer in cacheDir is used, and --file still works for hand entries.
export async function loadMeowdbSnapshot({
  world = 'Windia',
  contact,
  approved = false,
  cacheDir,
  refresh = false,
  maxAgeMs = MEOWDB_DEFAULT_MAX_AGE_MS,
  minIntervalMs = MEOWDB_MIN_INTERVAL_MS,
  token,
  fetchImpl,
  sleepImpl,
  now = Date.now,
} = {}) {
  const stored = cacheDir ? await readJson(join(cacheDir, cacheName(world))) : null;
  const withinWindow = stored && now() - stored.fetchedAt <= maxAgeMs;
  if (stored && !refresh && withinWindow) return parsePriceSnapshot(stored.snapshot, 'niadb', world, now());
  if (!approved) {
    throw new Error('MeowDB has not approved this tool yet, so only a stored snapshot is read. '
      + `Send the four-line email described at ${MEOWDB_PERMISSION.page}#ask, then run with --approved. `
      + 'A local snapshot through --file works without approval.');
  }
  const networkDir = fetchImpl
    ? cacheDir
    : join(process.env.LOCALAPPDATA ?? process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'),
      'com.itechify.minerva', 'niadb-requests');
  const interval = fetchImpl ? minIntervalMs : Math.max(MEOWDB_MIN_INTERVAL_MS, minIntervalMs);
  const request = url => requestJson(url, networkDir, { contact, token, minIntervalMs: interval, sleepImpl, now, fetchImpl });
  // Past the window, the version probe decides whether a full read is needed. It answers for
  // Windia only, so a Zenith answer is read again once its window is past.
  if (stored?.version && !refresh && keyOf(world) === 'windia'
    && (await request(MEOWDB_VERSION_URL)).data?.version === stored.version) {
    return parsePriceSnapshot(stored.snapshot, 'niadb', world, now());
  }
  const answer = await request(meowdbFeedUrl(world));
  const snapshot = parseMeowdbFeed(answer.data, { world, observedAt: new Date(now()).toISOString() });
  if (cacheDir) {
    await writeJson(join(cacheDir, cacheName(world)), {
      fetchedAt: now(),
      version: answer.snapshotVersion ?? null,
      snapshot,
    });
  }
  return parsePriceSnapshot(snapshot, 'niadb', world, now());
}

export function meowdbFeedUrl(world) {
  const key = keyOf(world);
  if (key === 'windia') return MEOWDB_FEED_URL;
  if (key === 'zenith') return `${MEOWDB_FEED_URL}?world=zenith`;
  throw new Error(`MeowDB prices are served per world, and only as Windia or Zenith (got ${world}).`);
}

export function parseMeowdbFeed(payload, { world = 'Windia', observedAt } = {}) {
  const key = keyOf(world);
  const declared = payload?.meta?.world ?? payload?.world;
  if (declared && String(declared).toLowerCase() !== key) {
    throw new Error(`The MeowDB payload carries ${declared} prices, not ${world}.`);
  }
  const rows = Array.isArray(payload?.items) ? payload.items
    : Array.isArray(payload?.table?.rows) ? payload.table.rows
    : null;
  if (!rows?.length) throw new Error('The MeowDB payload carried no price rows.');

  const items = [];
  for (const row of rows) {
    const gameItemId = row?.iconKey ?? row?.itemId;
    if (!gameItemId) continue;
    const entry = { gameItemId: String(gameItemId) };
    for (const [field, aliases] of PRICE_FIELDS) {
      for (const alias of aliases) {
        if (Number.isSafeInteger(row[alias]) && row[alias] > 0) {
          entry[field] = row[alias];
          break;
        }
      }
    }
    if (Object.keys(entry).length < 2) continue;
    if (typeof row.observed === 'string' && row.observed) entry.observedAt = row.observed;
    items.push(entry);
  }
  if (!items.length) throw new Error('No MeowDB row in this payload carries a price.');
  return {
    version: 2,
    source: 'niadb',
    world: key === 'zenith' ? 'Zenith' : 'Windia',
    observedAt: typeof payload?.meta?.generatedAt === 'string' && payload.meta.generatedAt
      ? payload.meta.generatedAt
      : observedAt,
    items,
    attribution: {
      credit: payload?.meta?.credit ?? MEOWDB_CREDIT.name,
      link: payload?.meta?.linkedFrom ?? MEOWDB_CREDIT.link,
      required: payload?.meta?.attributionRequired ?? true,
    },
  };
}

async function requestJson(url, networkDir, { fetchImpl = globalThis.fetch, now, ...options }) {
  if (!networkDir) return fetchJson(url, { ...options, fetchImpl });
  await mkdir(networkDir, { recursive: true });
  const lockPath = join(networkDir, 'request.lock');
  const statePath = join(networkDir, 'request-state.json');
  // Hold the lock for the response body, including the HTTP layer's optional retry.
  // Another process can try again after this command exits.
  let lock;
  try {
    lock = await open(lockPath, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('A MeowDB request is already in progress.');
    throw error;
  }
  try {
    const state = await readJson(statePath);
    const wait = options.minIntervalMs - (now() - Number(state?.lastRequestAt ?? -Infinity));
    if (wait > 0) await (options.sleepImpl ?? defaultSleep)(wait);
    return await fetchJson(url, {
      ...options,
      fetchImpl: async (...args) => {
        await writeJson(statePath, { lastRequestAt: now() });
        return fetchImpl(...args);
      },
    });
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

function keyOf(world) {
  return String(world).toLowerCase();
}

function cacheName(world) {
  return `meowdb-${keyOf(world)}.json`;
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function writeJson(file, value) {
  await mkdir(join(file, '..'), { recursive: true });
  const temporary = `${file}.${randomUUID()}.part`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  try {
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
