// Real compiled mobile UI and loopback API/PG. Capacitor callbacks are simulated, not Android evidence.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { Pool } from 'pg';
import bcrypt from 'bcryptjs';
const origin = new URL(process.env.KARMA_TEST_ORIGIN);
const database = new URL(process.env.KARMA_TEST_DATABASE_URL);
assert.equal(origin.hostname,'127.0.0.1');
assert.equal(database.hostname,'127.0.0.1');
assert.equal(database.pathname,'/karma_test');
const pool = new Pool({connectionString:database.href});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const uid = randomUUID(), username = 'rc44'+uid.slice(0,8), password = randomUUID()+'Aa1!';
const directory = process.env.KARMA_UI_EVIDENCE || '/tmp/karma-rc44-ui';
await mkdir(directory,{recursive:true});
try {
  await pool.query('INSERT INTO "User" (id,username,password,email,"updatedAt") VALUES ($1,$2,$3,$4,NOW())',[uid,username,await bcrypt.hash(password,10),username+'@example.invalid']);
  const page = await browser.newPage({baseURL:origin.origin,viewport:{width:360,height:726}});
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const url = new URL(route.request().url());
    if(url.origin!==origin.origin)return route.abort();
    if(url.pathname.startsWith('/api/'))return route.continue();
    const path=resolve('mobile-dist','.'+url.pathname);
    if(!path.startsWith(resolve('mobile-dist')+'/'))return route.abort();
    return route.fulfill({path});
  });
  await page.addInitScript(()=>{
    const send = fetch.bind(window);
    window.androidBridge={};
    window.notice=null;window.noticeHandler=null;window.chatCalls=0;
    const methods = names=>names.map(name=>({name,rtype:'promise'}));
    window.Capacitor={
      PluginHeaders:[{name:'KarmaSpeech',methods:[...methods(['listen','stop','speak','stopSpeaking','resumeWake','wakeState','acknowledgeWake','removeListener']),{name:'addListener',rtype:'callback'}]},{name:'App',methods:[...methods(['removeListener','getState','getLaunchUrl']),{name:'addListener',rtype:'callback'}]},{name:'LocalNotifications',methods:[...methods(['checkPermissions','requestPermissions','getPending','cancel','schedule']),{name:'addListener',rtype:'callback'}]},{name:'KarmaApi',methods:methods(['request'])},{name:'KarmaAssistantNotification',methods:[...methods(['configure','update','open','close','removeListener']),{name:'addListener',rtype:'callback'}]}],
      nativeCallback(plugin,method,input,callback){if(plugin==='KarmaAssistantNotification')window.noticeHandler=callback;return 'callback-1';},
      async nativePromise(plugin,method,input){
        if(plugin==='KarmaSpeech'){
          if(method==='listen')return new Promise(resolve=>{window.pendingRecognition=resolve;});
          if(method==='stop'){window.stoppedRecognition=true;window.pendingRecognition?.({transcript:'add a task called Late microphone duplicate',confidence:1});window.pendingRecognition=null;}
          if(method==='wakeState')return {enabled:false,status:'off',openedFromWake:false};
          return {};
        }
        if(plugin==='App')return {isActive:true};
        if(plugin==='LocalNotifications')return {display:'granted',notifications:[]};
        if(plugin==='KarmaAssistantNotification'){
          if(method==='configure'){window.noticeOwner=input;return {scope:'fixture-scope'};}
          if(method==='update')window.notice=input;
          if(method==='close')window.notice=null;
          return {};
        }
        if(plugin!=='KarmaApi'||method!=='request')throw Error('Unavailable fixture bridge');
        if(input.path==='/api/assistant/chat')window.chatCalls++;
        const headers={'Content-Type':'application/json'};
        if(input.account)headers['X-Karma-Account']=input.account;
        if(input.approval)headers['X-Karma-Approval']='user';
        const r=await send(input.path,{method:input.method,body:input.body,headers});
        return {status:r.status,body:await r.text()};
      }
    };
  });
  await page.goto('/index.html');
  await page.locator('[name="username"]').fill(username);
  await page.locator('#mobile-password').fill(password);
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('Sign in').click();
  await button('Synced').waitFor();
  await button('Focus').click();
  for(const height of [640,726,800]){
    await page.setViewportSize({width:360,height});
    const surface=page.locator('[data-focus-surface]');
    const fit=await surface.evaluate(node=>({client:node.clientHeight,scroll:node.scrollHeight}));
    if (fit.scroll > fit.client + 1) {
      console.log(await surface.evaluate(node=>[...node.querySelectorAll(".field-focus-content, .field-focus-content > *, .field-focus-stage > *")].map(x=>({class:x.className,height:x.clientHeight,scroll:x.scrollHeight,flex:getComputedStyle(x).flex,min:getComputedStyle(x).minHeight}))));
      await page.screenshot({path:directory+"/focus-failed.png"});
    }
    assert.ok(fit.scroll<=fit.client+1,JSON.stringify({height,...fit}));
    for(const label of ['Focus task','Start focus','Reset']){
      const target=label==='Focus task'?page.getByLabel(label):button(label);
      const bounds=await target.boundingBox();
      const navigation=await page.getByRole('navigation',{name:'Karma tabs'}).boundingBox();
      assert.ok(bounds.y+bounds.height<=navigation.y,`${label} overlaps nav at ${height}`);
    }
  }
  await page.screenshot({path:directory+'/focus.png'});
  await button('Account and appearance').click();
  await page.getByRole('navigation',{name:'Settings categories'}).waitFor();
  assert.equal(await page.getByRole('group',{name:'Choose a theme'}).count(),0);
  await page.screenshot({path:directory+'/settings.png'});
  await button('Themes and appearance').click();
  assert.equal(await page.locator('.theme-choice').count(),21);
  await button('Orchid, dark theme').click();
  await page.screenshot({path:directory+'/themes.png'});
  await button('Back').click();
  await button('Account settings').click();
  await page.getByRole('region',{name:'Account credentials'}).waitFor();
  assert.equal(await page.locator('.theme-choice').count(),0);
  await button('Back').click();
  await button('Assistant settings').click();
  await button('Show Skar in notifications').waitFor();
  await button('Show Skar in notifications').click();
  await button('Back').click();
  await button('Back').click();
  await page.waitForFunction(()=>window.notice&&window.noticeHandler);
  const notify=text=>page.evaluate(text=>window.noticeHandler({kind:'reply',text,revision:window.notice.revision,scope:'fixture-scope'}),text);
  await notify('start a focus timer of 15 mins');
  await page.waitForFunction(()=>window.notice.messages.some(text=>/started a 15.minute/i.test(text)));
  assert.equal(await page.locator('[data-focus-state="running"]').count(),1);
  await page.evaluate(()=>Object.defineProperty(document,'hidden',{configurable:true,get:()=>true}));
  await notify('pause my focus timer');
  await page.waitForFunction(()=>window.notice.messages.some(text=>/paused/i.test(text)));
  await button('Assistant').click();
  await page.getByTitle('Speak', {exact:true}).click();
  await page.waitForFunction(()=>typeof window.pendingRecognition==='function');
  await notify('add a task called Notification reading');
  await page.waitForFunction(()=>window.notice.messages.some(text=>/Notification reading/.test(text)&&/saved|queued/i.test(text)));
  await page.waitForFunction(()=>window.notice.state!=='thinking');
  await page.waitForResponse(r=>r.url().includes('/api/sync/push')&&r.status()===200).catch(async()=>{await button('Synced').click();});
  const count=(await pool.query('SELECT count(*)::int AS n FROM "Task" WHERE "userId"=$1 AND title=$2',[uid,'Notification reading'])).rows[0].n;
  assert.equal(count,1);
  await page.waitForFunction(()=>window.stoppedRecognition===true);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM "Task" WHERE "userId"=$1 AND title=$2',[uid,'Late microphone duplicate'])).rows[0].n,0);
  await page.evaluate(()=>window.noticeHandler({kind:'reply',text:'add a task called Must not execute',revision:'stale',scope:'fixture-scope'}));
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM "Task" WHERE "userId"=$1 AND title=$2',[uid,'Must not execute'])).rows[0].n,0);
  assert.equal(await page.locator('[data-compact-wake]').count(),0);
  assert.equal(await page.evaluate(()=>window.chatCalls),0);
  assert.deepEqual(errors,[]);
  console.log('PASS Focus fit at three heights; Settings categories; notification callbacks used shared Focus/task execution, persisted one task, rejected stale callback; zero chat API calls. Simulated Capacitor only.');
}finally{
  await browser.close();
  await pool.query('DELETE FROM "User" WHERE id=$1',[uid]);
  await pool.end();
}
