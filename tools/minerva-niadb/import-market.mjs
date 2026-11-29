import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadPriceSnapshot } from './source/price-feed.mjs';
import { parsePriceSnapshot } from './source/snapshot.mjs';
import { loadMeowdbSnapshot } from './source/meowdb.mjs';
import { queueMarketImport, toMarketImport } from './minerva-import.mjs';

try {
  const { values } = parseArgs({
    options: {
      world: { type: 'string', default: 'Windia' },
      source: { type: 'string' },
      file: { type: 'string' },
      'approved-feed': { type: 'string' },
      meowdb: { type: 'boolean' },
      approved: { type: 'boolean' },
      'cache-dir': { type: 'string' },
      'no-cache': { type: 'boolean' },
      refresh: { type: 'boolean' },
      'max-age-minutes': { type: 'string' },
      'item-id': { type: 'string' },
      'usual-price': { type: 'string' },
      'lowest-ask': { type: 'string' },
      'recent-sale': { type: 'string' },
      contact: { type: 'string' },
      'import-dir': { type: 'string' },
      'dry-run': { type: 'boolean' },
    },
  });
  const feedUrl = values['approved-feed'];
  const itemId = values['item-id'];
  if ([values.file, feedUrl, itemId, values.meowdb].filter(Boolean).length !== 1) {
    throw new Error('Specify exactly one of --file, --approved-feed, --meowdb, or --item-id.');
  }
  if (values.meowdb && values.source !== 'niadb') {
    throw new Error('--meowdb requires --source niadb.');
  }
  const suppliedPrices = ['usual-price', 'lowest-ask', 'recent-sale'];
  if (!itemId && suppliedPrices.some(key => values[key] !== undefined)) {
    throw new Error('Price flags require --item-id.');
  }
  const contact = values.contact ?? process.env.MARKET_FEED_CONTACT;
  if ((values.meowdb || feedUrl) && !contact) {
    throw new Error('Requests to MeowDB need --contact (or MARKET_FEED_CONTACT): its rules ask for a contact in the User-Agent.');
  }
  const snapshot = await readSnapshot(values, feedUrl, contact);
  const marketImport = toMarketImport(snapshot);
  if (values['dry-run']) {
    console.log(JSON.stringify(marketImport, null, 2));
  } else {
    const folder = values['import-dir']
      ?? (process.env.APPDATA && join(process.env.APPDATA, 'com.itechify.minerva', 'market-imports'));
    if (!folder) throw new Error('Set --import-dir or run on Windows with APPDATA set.');
    const queued = await queueMarketImport(folder, marketImport);
    console.log(`已提交 ${snapshot.world} 的 ${snapshot.items.size} 件商品给 Minerva。`);
    console.log(queued);
  }
  if (snapshot.attribution?.required) {
    const report = values['dry-run'] ? console.error : console.log;
    report(`署名：显示这批价格的地方要注明 ${snapshot.attribution.credit}，并链接 ${snapshot.attribution.link}`);
  }
} catch (error) {
  console.error(`导入失败：${error.message}`);
  process.exitCode = 1;
}

async function readSnapshot(values, feedUrl, contact) {
  if (values['item-id']) {
    return parsePriceSnapshot({
      version: 2,
      source: values.source,
      world: values.world,
      observedAt: new Date().toISOString(),
      items: [{
        gameItemId: values['item-id'],
        usualPrice: mesosFlag(values['usual-price'], '--usual-price'),
        lowestAsk: mesosFlag(values['lowest-ask'], '--lowest-ask'),
        recentSale: mesosFlag(values['recent-sale'], '--recent-sale'),
      }],
    }, values.source, values.world);
  }
  if (values.meowdb) {
    return loadMeowdbSnapshot({
      world: values.world,
      contact,
      approved: Boolean(values.approved),
      cacheDir: values['no-cache'] ? null : values['cache-dir'] ?? defaultCacheDir(),
      refresh: Boolean(values.refresh),
      maxAgeMs: values['max-age-minutes'] ? Number(values['max-age-minutes']) * 60_000 : undefined,
      token: process.env.MARKET_FEED_TOKEN,
    });
  }
  return loadPriceSnapshot({
    snapshotFile: values.file, feedUrl, contact,
    source: values.source, world: values.world, token: process.env.MARKET_FEED_TOKEN,
  });
}

function defaultCacheDir() {
  const base = process.env.LOCALAPPDATA ?? process.env.APPDATA;
  return base && join(base, 'com.itechify.minerva', 'market-import-cache');
}

function mesosFlag(value, name) {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) {
    throw new Error(`${name} needs a whole amount. For example, enter 30,000 for 30k.`);
  }
  return Number(text.replaceAll(',', ''));
}
