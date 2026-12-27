import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { parseCozy, refreshCozy, SIX_HOURS } from '../source/cozy.mjs';
import { loadPriceSnapshot } from '../source/price-feed.mjs';
import { toMarketImport } from '../minerva-import.mjs';

const now = Date.now();
const token = 'cozy_synthetic';
const world = 'Windia';
const data = { world: 'windia', updated_at: new Date(now).toISOString(),
  next_update_at: new Date(now + SIX_HOURS).toISOString(),
  items: [{game_id:4000001,item_id:77,usual:121,basis:'sold'},
    {game_id:4000002,item_id:90,usual:222,basis:'listed'},
    {game_id:null,item_id:91,usual:125}, {game_id:4000004,item_id:92,usual:null}] };
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cozy-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}
const response = () => Response.json(data, {headers:{etag:'"v1"'}});

test('Cozy game ID, site ID, timestamps and usual price stay distinct', async t => {
  const folder = await temp(t);
  const snapshotFile = join(folder,'data.json');
  await writeFile(snapshotFile, JSON.stringify(data));
  const s = await loadPriceSnapshot({source:'cozy', world, snapshotFile, now});
  const [line] = toMarketImport(s).lines;
  assert.equal(line.id,'cozy:windia:usual-price');
  assert.equal(Object.keys(line.prices).length,2);
  assert.deepEqual(line.prices['04000002'], {mesos:222,setAtUnixMs:now});
  assert.equal(parseCozy(data,world,now).links['04000001'],77);
  assert.equal(parseCozy({...data,world:'zenith'},'Zenith',now).snapshot.world,'Zenith');
});
test('reject wrong world, empty, duplicate, stale, future or fractional prices', () => {
  const one = data.items[0];
  for(const overrides of [{world:'zenith'},{items:[]},{items:[one,one]},
    {updated_at:new Date(now-86400001).toISOString()},{updated_at:new Date(now+1000).toISOString()},
    {items:[{...one,usual:1.1}]}]) assert.throws(()=>parseCozy({...data,...overrides},world,now));
});
test('one fetch per version, cache across starts, 304 retains original timestamp', async t => {
  const folder = await temp(t);
  let calls = 0;
  const options = { folder, world, now, token, fetchImpl: async (url,opts)=>{
    calls++;
    assert.equal(url,'https://cozy.markets/trade-api/dev/v1/usual-prices?world=windia');
    assert.equal(opts.headers.Authorization, 'Bearer ' + token);
    assert.equal(opts.redirect,'error');
    if(calls===1) return response();
    assert.equal(opts.headers['If-None-Match'],'"v1"');
    return new Response(null,{status:304});
  }};
  await refreshCozy(options);
  await refreshCozy({...options,now:now+1000});
  assert.equal(calls,1);
  assert.equal((await refreshCozy({...options,now:now+SIX_HOURS})).updated,now);
  assert.equal(calls,2);
  assert.equal((await readdir(join(folder,'market-imports'))).length,1);
  assert.ok(!(await readFile(join(folder,'cozy-windia-cache.json'),'utf8')).includes(token));
});
test('access failures stop at one request and keep previous cache',async t=>{
  const folder = await temp(t);
  await refreshCozy({folder,world,token,now,fetchImpl:response});
  for(const status of [401,403,429,503]){
    let calls=0;
    await assert.rejects(refreshCozy({folder,world,token,now:now+SIX_HOURS,
      fetchImpl:async()=>{calls++;return new Response(null,{status})}}));
    assert.equal(calls,1);
  }
  assert.equal((await readdir(join(folder,'market-imports'))).length,1);
  assert.equal(JSON.parse(await readFile(join(folder,'cozy-windia-cache.json'),'utf8')).updated,now);
});
test('session worker restores a cached import then exits on EOF (network disabled)',async t=>{
  const folder = await temp(t);
  await refreshCozy({folder,world,token,now,fetchImpl:response});
  await writeFile(join(folder,'cozy-key.dpapi'),'test data');
  const child = spawn(process.execPath,['--import=data:text/javascript,globalThis.fetch%3Dundefined',join(import.meta.dirname,'..','poll-cozy.mjs'),folder,world],{windowsHide:true});
  t.after(()=>{if(child.exitCode===null) child.kill()});
  const exited = once(child,'exit');
  child.stdin.write(token+'\n');
  let out='';
  child.stdout.on('data',b=>{out+=b});
  for(let i=0;i<80&&!out&&child.exitCode===null;i++) await delay(50);
  child.stdin.end();
  const [code] = await exited;
  assert.equal(code,0);
  assert.match(out,/Windia: 2 prices/);
  assert.ok(!out.includes(token));
  assert.equal((await readdir(join(folder,'market-imports'))).length,2);
});
