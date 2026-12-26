// Isolated real-browser IndexedDB acceptance; no application backend or credentials.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright-core";
const compiled=await build({stdin:{contents:`import {runWorkflowIndexedDbChecks} from "./tests/fixtures/local-workflow-browser.mjs"; import {runWorkflowReconciliationChecks} from "./tests/fixtures/workflow-reconciliation-browser.mjs"; window.runWorkflowIndexedDbChecks=async()=>[...await runWorkflowIndexedDbChecks(),...await runWorkflowReconciliationChecks()];`,resolveDir:process.cwd()},bundle:true,write:false,format:"iife",platform:"browser",target:"es2022"});
const server=createServer((req,res)=>{
  if(req.url==="/test.js"){res.setHeader("Content-Type","text/javascript");res.end(compiled.outputFiles[0].text);}
  else {res.setHeader("Content-Type","text/html");res.end('<!doctype html><script src="/test.js"></script>');}
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
let browser;
try {
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  const page=await browser.newPage();await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const results=await page.evaluate(()=>window.runWorkflowIndexedDbChecks());
  assert.equal(results.length,16);for(const result of results)console.log(`PASS: ${result}`);
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
