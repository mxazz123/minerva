// The one snapshot format this tool works in, documented in README.md. Every source is
// converted to it before anything is written, so the Minerva side never learns where a
// price came from beyond its source key.

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const GAME_ITEM_ID = /^0?[1-5]\d{6}$/;
export const MAX_PRICE_MESOS = 1e13;
const WORLDS = new Map([['windia', 'Windia'], ['zenith', 'Zenith']]);
const TIME_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const SOURCES = new Map([
  ['cozy', { name: 'Cozy Markets', metrics: [
    { field: 'usualPrice', slug: 'usual-price', label: '常见价' },
  ] }],
  ['niadb', { name: 'MeowDB', metrics: [
    { field: 'lowestAsk', slug: 'lowest-ask', label: '最低挂单' },
    { field: 'usualPrice', slug: 'usual-price', label: '常见价' },
  ] }],
  ['metacw', { name: 'MetaCW', metrics: [
    { field: 'lowestAsk', slug: 'lowest-ask', label: '最低挂单' },
    { field: 'recentSale', slug: 'recent-sale', label: '最近成交' },
  ] }],
]);

export function parsePriceSnapshot(snapshot, source, expectedWorld, now = Date.now()) {
  if (![1, 2].includes(snapshot?.version) || !Array.isArray(snapshot.items) || !snapshot.items.length) {
    throw new Error('Expected a price snapshot with at least one item.');
  }
  const declaredSource = snapshot.version === 1 ? 'niadb' : snapshot.source;
  const provider = SOURCES.get(source);
  if (!provider || source !== declaredSource) {
    throw new Error('The snapshot source must match --source (niadb, cozy or metacw).');
  }
  const world = WORLDS.get(String(snapshot.world).toLowerCase());
  if (!world || world.toLowerCase() !== String(expectedWorld).toLowerCase()) {
    throw new Error('The snapshot world must match --world (Windia or Zenith).');
  }
  const timestamp = parseObservedAt(snapshot.observedAt, 'observedAt');
  if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp > MAX_AGE_MS) {
    throw new Error('observedAt must include a timezone and be within the last 24 hours.');
  }

  const items = new Map();
  for (const row of snapshot.items) {
    const id = String(row?.gameItemId ?? '');
    if (!GAME_ITEM_ID.test(id)) {
      throw new Error(`Invalid game item ID: ${id}. Use a game ID, not a NiaDB page number.`);
    }
    const gameItemId = id.padStart(8, '0');
    if (items.has(gameItemId)) throw new Error(`Duplicate game item ID: ${gameItemId}.`);
    const observedAt = parseObservedAt(row.observedAt ?? snapshot.observedAt, `item ${gameItemId} observedAt`);
    if (observedAt > now || now - observedAt > MAX_AGE_MS) {
      throw new Error(`Item ${gameItemId}: observedAt must be within the last 24 hours.`);
    }
    const prices = {};
    for (const { field } of provider.metrics) {
      const amount = parseMesos(row[field], gameItemId, field);
      if (amount !== undefined) prices[field] = { mesos: amount, setAtUnixMs: observedAt };
    }
    if (!Object.keys(prices).length) {
      throw new Error(`Item ${gameItemId} needs a price supplied by ${provider.name}.`);
    }
    items.set(gameItemId, prices);
  }
  return { source, provider, world, timestamp, items, attribution: snapshot.attribution ?? null };
}

function parseObservedAt(value, label) {
  if (typeof value !== 'string' || !TIME_WITH_ZONE.test(value)) {
    throw new Error(`${label} must include a timezone.`);
  }
  return Date.parse(value);
}

function parseMesos(value, itemId, field) {
  if (value == null) return undefined;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_PRICE_MESOS) {
    throw new Error(`Item ${itemId}: ${field} must be a positive whole amount in mesos.`);
  }
  return value;
}
