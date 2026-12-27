// Started by Minerva. One key arrives on stdin, EOF ends the session.
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { FeedAccessError } from './source/http.mjs';
import { refreshCozy, saveAtomic, readJson } from './source/cozy.mjs';

const [folder, ...worlds] = process.argv.slice(2);
const controller = new AbortController();
const { signal } = controller;
const input = createInterface({ input: process.stdin, terminal: false });
input.once('close', () => controller.abort());
const parent = process.ppid;
const guard = setInterval(() => {
  try { process.kill(parent, 0); } catch (e) { if (e.code === 'ESRCH') controller.abort(); }
}, 3000);
guard.unref();

async function status(message) {
  console.log(new Date().toISOString(), message);
  await saveAtomic(join(folder, 'cozy-status.txt'), message);
}

function retryTime(header) {
  const time = /^\d+$/.test(header ?? '') ? Date.now() + Number(header) * 1000 : Date.parse(header);
  return Math.max(Date.now() + 30 * 60_000, Number.isFinite(time) ? time : 0);
}

async function poll(token) {
  if (!/^cozy_[\w-]{5,}$/.test(token) || !worlds.length || worlds.some(w => !['Windia', 'Zenith'].includes(w))) {
    return status('Check your Cozy API key and worlds.');
  }
  const pauseFile = join(folder, 'cozy-pause.json');
  const keyVersion = (await stat(join(folder, 'cozy-key.dpapi'))).mtimeMs;
  const pause = await readJson(pauseFile);
  if (pause?.version === keyVersion && [401, 403].includes(pause.status)) {
    return status('Cozy refused access (' + pause.status + '). Check approval and save your key again.');
  }
  let waitUntil = pause?.until ?? 0;
  const restored = new Set();
  while (!signal.aborted) {
    if (waitUntil > Date.now()) {
      await status('Rate limited. Waiting until ' + new Date(waitUntil).toLocaleString() + '.');
      await sleep(Math.min(waitUntil - Date.now(), 86400000), null, { signal });
      continue;
    }
    const summary = [];
    let due = Infinity;
    for (const world of new Set(worlds)) {
      signal.throwIfAborted();
      try {
        const result = await refreshCozy({ folder, world, token, signal, restore: !restored.has(world) });
        restored.add(world);
        due = Math.min(due, result.due);
        const stale = Date.now() - result.updated > 86400000 ? ' (stale)' : '';
        summary.push(world + ': ' + result.count + ' prices, ' + new Date(result.updated).toLocaleString() + stale);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof FeedAccessError) {
          waitUntil = error.status === 429 ? retryTime(error.retryAfter) : 0;
          await saveAtomic(pauseFile, JSON.stringify({ status: error.status, version: keyVersion, until: waitUntil }));
          if (!waitUntil) return status('Cozy refused access (' + error.status + '). Check approval and save your key again.');
          break;
        }
        // Response bodies, headers and exception text can contain sensitive data.
        summary.push(world + ': update failed. Keeping saved prices.');
        due = Math.min(due, Date.now() + 30 * 60_000);
      }
    }
    if (waitUntil > Date.now()) continue;
    await status(summary.join(' · '));
    await sleep(Math.max(60000, due - Date.now()), null, { signal });
  }
}

try {
  const first = await input[Symbol.asyncIterator]().next();
  if (!first.done) await poll(first.value);
} catch {
  if (!signal.aborted) {
    await status('Cozy importer failed. Check your configuration.');
    process.exitCode = 1;
  }
} finally {
  clearInterval(guard);
  input.close();
  process.stdin.destroy();
}
