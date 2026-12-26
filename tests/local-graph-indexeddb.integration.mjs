// Real Chromium / IndexedDB; no backend, credentials, or physical Android required.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
const compiled=await build({stdin:{contents:'import * as graph from "./tests/fixtures/local-graph-browser.mjs"; window.graph=graph;',resolveDir:process.cwd()},bundle:true,write:false,format:'iife',platform:'browser',target:'es2022'});
const server=createServer((req,res)=>{if(req.url==='/test.js'){res.setHeader('Content-Type','text/javascript');res.end(compiled.outputFiles[0].text);}else{res.setHeader('Content-Type','text/html');res.end('<!doctype html><script src="/test.js"></script>');}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser,context;
const accounts=[];
try {
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  context=await browser.newContext();const url=`http://127.0.0.1:${server.address().port}/`;
  const a=await context.newPage(), b=await context.newPage();await Promise.all([a.goto(url),b.goto(url)]);
  const call=(page,fn,...args)=>page.evaluate(([name,params])=>window.graph[name](...params),[fn,args]);
  const effects=async()=>[...await call(a,'effects'),...await call(b,'effects')];
  async function fixture(body,prefix='review task graph'){
    const account=`stage10-graph-${randomUUID()}`,nonce=randomUUID();accounts.push(account);await call(a,'seed',account);
    const preview=await call(a,'command',account,nonce,`${prefix} ${body}`);assert.match(preview,/Nothing was queued/);const id=preview.match(/[a-f0-9-]{36}/)[0];
    const cmd=(page,verb,lost=false)=>call(page,'command',account,nonce,`${verb} task graph ${id}`,lost);
    const state=()=>call(a,'state',account,id);const ack=m=>call(b,'acknowledge',account,m);
    return {account,nonce,id,cmd,state,ack};
  }
  const f=await fixture('set DSA to tier A and set OS to tier S then list reminders');
  assert.deepEqual((await f.state()).out,[]);await Promise.all([f.cmd(a,'run'),f.cmd(b,'run')]);
  const admitted=await f.state();assert.equal(admitted.out.length,2);assert.equal(new Set(admitted.out.map(m=>m.clientMutationId)).size,2);
  assert.deepEqual(new Set(admitted.out.map(m=>m.clientMutationId)),new Set(admitted.operations.slice(0,2)));
  console.log('PASS: cross-tab confirmation admits each mutation once');
  await f.ack(admitted.out[1]);await f.cmd(a,'continue');assert.deepEqual(await effects(),[]);assert.deepEqual((await f.state()).states,['claimed','applied','waiting']);
  await f.ack(admitted.out[0]);await call(b,'duplicateAck',f.account,admitted.out[0]);
  await Promise.all([f.cmd(a,'continue'),f.cmd(b,'continue')]);assert.deepEqual((await f.state()).states,['applied','applied','applied']);assert.deepEqual(await effects(),['read']);
  console.log('PASS: out-of-order and duplicate ACKs gate exactly one terminal read');
  const c=await fixture('set DSA to tier A then set OS to tier S then list reminders');await c.cmd(a,'run');const [m]= (await c.state()).out;
  await c.cmd(b,'cancel');await c.ack(m);await c.cmd(a,'continue');assert.deepEqual((await c.state()).states,['applied','cancelled','cancelled']);assert.deepEqual((await c.state()).out,[]);
  console.log('PASS: cancellation across tabs preserves admitted effects and blocks descendants');
  const l=await fixture('set DSA to tier A then list reminders');await l.cmd(a,'run');await l.ack((await l.state()).out[0]);await l.cmd(a,'continue',true);
  assert.deepEqual((await l.state()).states,['applied','uncertain']);await Promise.all([a.reload(),b.reload()]);await l.cmd(b,'continue');assert.deepEqual((await l.state()).states,['applied','uncertain']);assert.deepEqual(await effects(),[]);
  console.log('PASS: uncertain terminal outcome survives page reload without replay');
  const d=await fixture('set DSA to tier A then start focus for 25 minutes then pause music','review automatic task graph');await d.cmd(a,'run');await d.ack((await d.state()).out[0]);
  await Promise.all([call(a,'automatic',d.account,d.nonce),call(b,'automatic',d.account,d.nonce)]);
  const done=await d.state();assert.deepEqual(done.states,['applied','applied','applied']);assert.equal(JSON.parse(done.timer.snapshot).durationSeconds,1500);assert.deepEqual((await effects()).sort(),['audio','focus']);
  console.log('PASS: cross-tab automatic graph uses shared Focus authority and one simulated audio effect');
  const h=await fixture('set DSA to tier A then list reminders');await h.cmd(a,'run');const [historical]=(await h.state()).out;await h.ack(historical);
  await call(a,'fillGraphCapacity',h.account);
  const reviews=await Promise.all([call(a,'previewAfterExpiry',h.account,h.nonce,h.id),call(b,'previewAfterExpiry',h.account,h.nonce,h.id)]);
  assert.equal(reviews.filter(r=>r.includes('Nothing was queued')).length,1);
  assert.equal((await h.state()).archived,true);assert.deepEqual((await h.state()).states,['applied','waiting']);
  await call(b,'duplicateAck',h.account,historical);await Promise.all([a.reload(),b.reload()]);
  assert.match(await h.cmd(b,'status'),/Archived historical graph/);await h.cmd(a,'run');await h.cmd(b,'continue');
  assert.deepEqual((await h.state()).out,[]);assert.deepEqual(await effects(),[]);
  console.log('PASS: cross-tab capacity archival preserves exact evidence and prevents expired review replay');
  const offlineAccount=`stage10-offline-${randomUUID()}`;accounts.push(offlineAccount);
  await call(a,'seed',offlineAccount);await a.bringToFront();await call(a,'offlineOwnership',offlineAccount);
  try {
    await context.setOffline(true);await a.waitForFunction(()=>navigator.onLine===false&&document.visibilityState==='visible');
    await call(a,'admitOfflineTask',offlineAccount);assert.equal((await call(a,'offlineOutbox',offlineAccount)).length,1);
    await call(a,'offlineOwnership',offlineAccount,false);await assert.rejects(call(a,'admitOfflineTask',offlineAccount));
    assert.equal((await call(a,'offlineOutbox',offlineAccount)).length,1);
    console.log('PASS: foreground offline task admission preserves queued work after ownership revocation');
  } finally {await context.setOffline(false);await call(a,'offlineOwnershipReset');}
}finally{
  try {const page=context?.pages()[0];if(page)for(const account of accounts)await page.evaluate(account=>window.graph.cleanup(account),account);}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
