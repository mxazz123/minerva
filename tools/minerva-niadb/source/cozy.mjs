// Cozy Markets developer API. No calls to the site's private search or shop APIs.
import { join } from 'node:path';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { fetchJson } from './http.mjs';
import { GAME_ITEM_ID, parsePriceSnapshot } from './snapshot.mjs';
import { queueMarketImport, toMarketImport } from '../minerva-import.mjs';

export const SIX_HOURS = 6 * 60 * 60_000;
const BASE = 'https://cozy.markets/trade-api/dev/v1/usual-prices';
const AGENT = 'Minerva-Market-Import/3.0 (+https://github.com/mxazz123/minerva)';

function worldKey(world) {
  const key = String(world).toLowerCase();
  if (!['windia', 'zenith'].includes(key)) throw new Error('Unknown Cozy world.');
  return key;
}

function date(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  return Date.parse(value);
}

export function parseCozy(payload, world, now = Date.now()) {
  if (worldKey(payload?.world) !== worldKey(world) || !Array.isArray(payload.items)) {
    throw new Error('Invalid Cozy world or missing items.');
  }
  const updated = date(payload.updated_at);
  if (!Number.isFinite(updated)) throw new Error('Invalid Cozy timestamp.');
  const links = {};
  const items = [];
  const ambiguous = new Set();
  for (const row of payload.items) {
    if (!GAME_ITEM_ID.test(String(row?.game_id))) continue;
    const gameItemId = String(row.game_id).padStart(8, '0');
    if (row.item_id > 0 && Number.isSafeInteger(row.item_id)) {
      if (links[gameItemId] && links[gameItemId] !== row.item_id) ambiguous.add(gameItemId);
      links[gameItemId] = row.item_id;
    }
    if (row.usual == null || row.usual === 0) continue;
    items.push({ gameItemId, usualPrice: row.usual });
  }
  for (const id of ambiguous) delete links[id];
  const snapshot = parsePriceSnapshot({
    version: 2, source: 'cozy', world, observedAt: new Date(updated).toISOString(), items,
    attribution: { required: true, credit: 'Cozy Markets', link: 'https://cozy.markets' },
  }, 'cozy', world, now);
  const next = date(payload.next_update_at);
  const due = next > updated ? Math.min(next, updated + SIX_HOURS * 2) : updated + SIX_HOURS;
  return { snapshot, links, due };
}

export async function saveAtomic(path, contents) {
  const part = path + '.' + process.pid + '.tmp';
  await writeFile(part, contents, { mode: 0o600 });
  await rename(part, path);
}

export async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT' || e instanceof SyntaxError) return null;
    throw e;
  }
}

// The on-disk cache is the validated Market Import plus numeric page IDs.
// Never persist the raw response, authorization header or user credentials.
export async function refreshCozy({ folder, world, token, signal, fetchImpl, now = Date.now(), restore = false }) {
  const key = worldKey(world);
  if (!/^cozy_[a-zA-Z0-9_-]{5,}$/.test(token ?? '')) throw new Error('Missing Cozy key.');
  const cachePath = join(folder, 'cozy-' + key + '-cache.json');
  const linkPath = join(folder, 'cozy-' + key + '-links.json');
  const imports = join(folder, 'market-imports');
  let cache = await readJson(cachePath);
  const line = cache?.market?.lines?.[0];
  if (line?.id !== 'cozy:' + key + ':usual-price' || !line?.prices || !cache.links
    || !Number.isFinite(cache.updated) || cache.updated > now || !Number.isFinite(cache.due)) cache = null;
  let fetched = false;
  if (!cache || now >= cache.due) {
    const etag = cache?.etag;
    const result = await fetchJson(BASE + '?world=' + key, {
      userAgent: AGENT, token, signal, fetchImpl, maxBytes: 8_000_000,
      headers: etag ? { 'If-None-Match': etag } : {},
      attempts: 1, allowNotModified: Boolean(etag),
    });
    if (result.notModified) {
      cache.due = now + 30 * 60_000;
    } else {
      const { snapshot, links, due } = parseCozy(result.data, world, now);
      if (cache && snapshot.timestamp < cache.updated) throw new Error('Outdated Cozy response.');
      cache = { market: toMarketImport(snapshot), links, updated: snapshot.timestamp,
        due: due > now ? due : now + 30 * 60_000, etag: result.etag };
      fetched = true;
    }
    await saveAtomic(cachePath, JSON.stringify(cache));
  }
  signal?.throwIfAborted();
  if (restore || fetched) {
    await saveAtomic(linkPath, JSON.stringify(cache.links));
    await queueMarketImport(imports, cache.market);
  }
  return { count: Object.keys(cache.market.lines[0].prices).length, updated: cache.updated, due: cache.due, fetched };
}
