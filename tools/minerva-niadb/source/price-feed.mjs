import { readFile } from 'node:fs/promises';
import { fetchJson } from './http.mjs';
import { parsePriceSnapshot } from './snapshot.mjs';
import { parseMeowdbFeed } from './meowdb.mjs';
import { parseCozy } from './cozy.mjs';

// Reads a snapshot from a local file or an authorized feed address and hands back the one
// format in snapshot.mjs. A file or address that already carries that format is taken as-is;
// a raw MeowDB payload is converted by the MeowDB module first.
export async function loadPriceSnapshot({ snapshotFile, feedUrl, contact, source, world, token, fetchImpl, now = Date.now() }) {
  if (!snapshotFile && (source === 'cozy' || /(^|\.)cozy\.markets$/i.test(new URL(feedUrl).hostname))) {
    throw new Error('Use the Cozy Markets importer for live requests.');
  }
  if (!snapshotFile && /(^|\.)meowdb\.com$/i.test(new URL(feedUrl).hostname)) {
    throw new Error('Use --meowdb for MeowDB so its approval and request limits apply.');
  }
  const payload = snapshotFile
    ? JSON.parse((await readFile(snapshotFile, 'utf8')).replace(/^\uFEFF/, ''))
    : (await fetchJson(feedUrl, { contact, token, fetchImpl })).data;
  if (source === 'cozy' && payload?.updated_at) return parseCozy(payload, world, now).snapshot;
  const snapshot = !payload?.version && source === 'niadb'
    ? parseMeowdbFeed(payload, { world, observedAt: new Date(now).toISOString() })
    : payload;
  return parsePriceSnapshot(snapshot, source, world, now);
}

// A snapshot built on the command line still goes through the same checks.
export { parsePriceSnapshot };
