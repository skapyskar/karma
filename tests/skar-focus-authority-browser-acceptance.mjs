// Isolated browser storage only: no app server, credentials or production DB.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { fileURLToPath } from "node:url";
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
assert.ok(executablePath, "Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH to your Chromium executable.");
const root = fileURLToPath(new URL("..", import.meta.url));
const bundle = await build({stdin:{contents:`import {executeAccountFocus} from './src/lib/assistant/focusAuthority'; import {setMeta,getMeta} from './src/lib/offline/db'; import {executeWorkerFocus,inspectWorkerReviewedFocus,executeWorkerReviewedFocus} from './src/lib/assistant/workerFocusCommand'; Object.assign(window,{executeAccountFocus,setMeta,getMeta,executeWorkerFocus,inspectWorkerReviewedFocus,executeWorkerReviewedFocus});`,resolveDir:root},bundle:true,write:false,platform:"browser",format:"iife"});
const browser=await chromium.launch({executablePath,headless:true,args:["--no-sandbox"]});
try {
  const context=await browser.newContext();
  await context.route("https://localhost/**",route=>route.fulfill({status:200,contentType:route.request().url().endsWith("/focus.js")?"application/javascript":"text/html",body:route.request().url().endsWith("/focus.js")?bundle.outputFiles[0].text:'<html><script src="/focus.js"></script></html>'}));
  const a=await context.newPage(),b=await context.newPage();
  await Promise.all([a.goto("https://localhost/"),b.goto("https://localhost/")]);
  await a.evaluate(async()=>{await window.setMeta('synthetic-a','userProfile',{id:'synthetic-a'});await window.setMeta('synthetic-b','userProfile',{id:'synthetic-b'});});
  const results=await Promise.all([a,b].map((page,i)=>page.evaluate(minutes=>window.executeAccountFocus('synthetic-a',{kind:'start',minutes},()=>true),25+i*20)));
  assert.equal(results.filter(r=>r.ok).length,1);
  assert.equal(results.find(r=>!r.ok).reason,'running');
  const winner=results.find(r=>r.ok);
  assert.equal(await b.evaluate(async()=>(await window.executeAccountFocus('synthetic-a',{kind:'status'},()=>true)).session.endsAt),winner.session.endsAt);
  assert.equal(await b.evaluate(async()=>(await window.executeAccountFocus('synthetic-b',{kind:'status'},()=>true)).state.state),'idle');
  assert.equal(await b.evaluate(async()=>(await window.executeAccountFocus('synthetic-a',{kind:'pause'},()=>true)).state.state),'paused');
  assert.equal(await a.evaluate(async()=>(await window.executeAccountFocus('synthetic-a',{kind:'status'},()=>true)).state.state),'paused');
  // One origin, separate runtimes, synthetic identities only. Simulate the JS
  // grant predicate here; the Android native grant requires a device test.
  const nonce='12345678-1234-4234-8234-123456789abc';
  const scope=await a.evaluate(async nonce=>{localStorage.setItem('karma.mobile.account','synthetic-a');localStorage.setItem('karma-wake-session-v1',nonce);return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('synthetic-a\0'+nonce))),b=>b.toString(16).padStart(2,'0')).join('');},nonce);
  const id='12345678-1234-4234-8234-123456789abd';
  const invoke=(page,text,id)=>page.evaluate(({scope,text,id,nonce})=>window.executeWorkerFocus(scope,text,id,nonce,localStorage,async()=>({userProfile:{id:'synthetic-a'},tasks:[]}),{account:'synthetic-a',current:()=>true}),{scope,text,id,nonce});
  const before=await a.evaluate(async()=>(await window.executeAccountFocus('synthetic-a',{kind:'status'},()=>true)).state.durationSeconds);
  const edits=await Promise.all([invoke(a,'extend focus by 5 minutes',id),invoke(b,'extend focus by 5 minutes',id)]);
  assert.deepEqual(edits.map(r=>r.status).sort(),['create_complete','duplicate']);
  assert.equal(await a.evaluate(async()=>(await window.executeAccountFocus('synthetic-a',{kind:'status'},()=>true)).state.durationSeconds),before+300);
  // Synthetic confirmed task receipt. Exercise the actual two-page transaction
  // without requiring a real backend, native grant or user account.
  await a.evaluate(async nonce=>{
    await window.executeAccountFocus('synthetic-a',{kind:'stop'},()=>true);
    const proposalId='12345678-1234-4234-8234-123456789abe', mutationId='12345678-1234-4234-8234-123456789abf', now=Date.now();
    await window.setMeta('synthetic-a','nova.local-workflow.v1:'+proposalId,{proposalId,turnId:crypto.randomUUID(),queuedAt:now,steps:[{taskId:'task-a',mutationId,expectedVersion:1,reviewedPayload:{taskId:'task-a',expectedVersion:1,timeZone:'UTC',title:'Algorithms'},label:'DSA',outcome:{status:'applied',version:2}}],focusAfter:{minutes:25,nonce,expires:now+600000,state:'waiting'}});
    await window.setMeta('synthetic-a','nova.local-workflow.latest.v1',proposalId);
  },nonce);
  const candidate=await a.evaluate(scope=>window.inspectWorkerReviewedFocus(scope,'start reviewed focus for 25 minutes',localStorage,async()=>({userProfile:{id:'synthetic-a'},tasks:[]})),scope);
  assert.equal(candidate.status,'create_candidate');
  const continuations=await Promise.all([a,b].map(page=>page.evaluate(({scope,nonce,candidate})=>window.executeWorkerReviewedFocus(scope,'start reviewed focus for 25 minutes',crypto.randomUUID(),nonce,'focus-handoff:'+candidate.focusHandoffId,localStorage,async()=>({userProfile:{id:'synthetic-a'},tasks:[]}),{account:'synthetic-a',current:()=>true}),{scope,nonce,candidate})));
  assert.equal(continuations.filter(r=>r.status==='create_complete').length,1);
  const reviewed=await b.evaluate(async proposalId=>({receipt:await window.getMeta('synthetic-a','nova.local-workflow.v1:'+proposalId),timer:await window.executeAccountFocus('synthetic-a',{kind:'status'},()=>true)}),candidate.focusHandoffId);
  assert.equal(reviewed.receipt.focusAfter.state,'started');assert.equal(reviewed.timer.session.endsAt,reviewed.receipt.focusAfter.startedAt+1500000);
  console.log('PASS: real Chromium reviewed handoff transaction.');
  console.log('PASS: real Chromium two-page Focus authority, account isolation and shared timer state.');
  await context.close();
} finally { await browser.close(); }
