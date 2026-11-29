import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export function toMarketImport(snapshot) {
  const worldKey = snapshot.world.toLowerCase();
  const lines = [];
  for (const { field, slug, label } of snapshot.provider.metrics) {
    const prices = {};
    for (const [itemId, item] of snapshot.items) {
      if (item[field]) prices[itemId] = item[field];
    }
    if (!Object.keys(prices).length) continue;
    const region = snapshot.world === 'Windia' ? '' : ` ${snapshot.world}`;
    lines.push({
      id: `${snapshot.source}:${worldKey}:${slug}`,
      name: `${snapshot.provider.name}${region} ${label}`,
      prices,
    });
  }
  return { version: 2, lines };
}

export async function queueMarketImport(folder, marketImport) {
  await mkdir(folder, { recursive: true });
  const filename = `market-${randomUUID()}.json`;
  const temporary = join(folder, `.${filename}.part`);
  const destination = join(folder, filename);
  try {
    await writeFile(temporary, JSON.stringify(marketImport, null, 2) + '\n', { flag: 'wx' });
    await rename(temporary, destination);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return destination;
}
