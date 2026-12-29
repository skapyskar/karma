// Real dashboard components; synthetic signed-in props and no network/backend requests.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const user = { id: "mascot-demo", name: "Karma", username: "karma", email: "demo@example.invalid", xp: 45, coins: 10, streakDays: 2 };
const ui = await build({ stdin: { contents: `
import { createRoot } from 'react-dom/client';
import MobileDashboard from './mobile/Dashboard';
import Overview from './src/app/dashboard/components/Overview';
import ThemeProvider from './src/app/components/theme';
import RewardProvider from './src/app/components/RewardLayer';
const user = ${JSON.stringify(user)};
const data = {user, dayLogs:[], dailyTasks:[], weeklyTemplates:[], backlogTasks:[], famSummary:null};
createRoot(document.getElementById('root')).render(<ThemeProvider><RewardProvider>{location.pathname === "/web"
? <Overview {...data} activePage={0} userId={user.id} hydrated={false}/>
: <MobileDashboard {...data} native={false}/>}</RewardProvider></ThemeProvider>);
`, resolveDir: process.cwd(), loader:"tsx" }, write:false, bundle:true, format:"esm", jsx:"automatic",
  target:"chrome100", define:{"process.env.NODE_ENV":'"production"'},
  alias:{"next/navigation":resolve("mobile/platform.ts"),"next-auth/react":resolve("mobile/platform.ts")} });
const css = execFileSync(resolve("node_modules/.bin/tailwindcss"),["-i","mobile/styles.css","--minify"],{encoding:"utf8",maxBuffer:8*1024*1024});
const themes = JSON.parse(await readFile("src/app/components/themes.json","utf8"));
const sprites = ["skar","moss","skar-assistant","pip","scout","skar-celebration","link-and-loop","tock"];
for (const {id} of themes) for (const sprite of sprites) assert.ok((await stat(`public/mascots/themes/${id}/${sprite}.svg`)).size);
const gym = await readFile("public/mascots/training.svg","utf8");
for (const pose of ["welcome","working","rest","listen","firefly","team","celebrating","sleeping"]) {
  for (const layer of ["stage","actor","gear"]) assert.equal(gym.split(`id="${pose}-${layer}"`).length,2);
}
const mime={".svg":"image/svg+xml",".webp":"image/webp",".png":"image/png",".woff2":"font/woff2",".jpg":"image/jpeg",".mp3":"audio/mpeg"};
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,"http://127.0.0.1").pathname;
  const reply=(type,body,code=200)=>{res.writeHead(code,{"content-type":type});res.end(body);};
  if(path==="/mobile"||path==="/web")return reply("text/html",'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
  if(path==="/bundle.js")return reply("text/javascript",ui.outputFiles[0].contents);
  if(path==="/app.css")return reply("text/css",css);
  if(path.startsWith("/api/"))return reply("application/json","{}",401);
  const file=resolve("public","."+path);
  if(file.startsWith(resolve("public")+"/")) { try { return reply(mime["."+file.split(".").pop()]||"application/octet-stream",await readFile(file)); }catch{} }
  reply("text/plain","not found",404);
});
await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
const origin="http://127.0.0.1:"+server.address().port;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args:["--no-sandbox","--disable-dev-shm-usage"]});
try {
  for (const [name,viewport] of [["mobile",{width:390,height:844}],["web",{width:1440,height:900}]]) {
    const page=await browser.newPage({viewport,reducedMotion:"reduce"});page.setDefaultTimeout(30000);
    const errors=[];page.on("pageerror",error=>{ errors.push(error.message); console.error(error.message); });
    await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await page.goto(origin+"/"+name,{waitUntil:"domcontentloaded"}); console.log("Checking",name,"dashboard");
    const hero=page.locator("section[aria-label=\"Your Karma journey\"] [data-workout=working]").first();
    await hero.waitFor({state:"visible"}).catch(async err=>{console.error("DOM:",(await page.locator("body").innerText()).slice(0,750),"art:",await page.locator("svg[data-workout], [data-workout]").count(),"URL:",page.url());throw err;});
    assert.equal(await hero.locator(".karma-training-gear").evaluate(el=>getComputedStyle(el).animationName),"none");
    assert.ok(await hero.evaluate(el=>el.getBBox().width>200),"workout geometry must actually load");
    if(process.env.KARMA_UI_EVIDENCE) await page.screenshot({path:process.env.KARMA_UI_EVIDENCE+"/"+name+"-today.png"});
    async function settings() {
      if(name==="mobile") {
        await page.getByRole("button",{name:"Account and appearance"}).click();
        await page.getByRole("button",{name:"Themes and appearance",exact:true}).click();
      } else await page.locator("summary").filter({hasText:"Appearance"}).click();
    }
    await settings();
    const panel=page.getByRole("group",{name:"Mascot style"});
    const gymChoice=panel.getByRole("button",{name:/Gym/});
    const normal=panel.getByRole("button",{name:/Normal/});
    assert.equal(await gymChoice.getAttribute("aria-pressed"),"true");
    assert.equal(await page.locator(".theme-choice").count(),themes.length);
    if(process.env.KARMA_UI_EVIDENCE) await page.screenshot({path:process.env.KARMA_UI_EVIDENCE+"/"+name+"-settings.png"});
    await normal.click();assert.equal(await normal.getAttribute("aria-pressed"),"true");
    const dark=themes.find(x=>x.mode==="dark"), light=themes.find(x=>x.mode==="light");
    for(const theme of [dark,light]) {
      await page.getByRole("button",{name:`${theme.name}, ${theme.mode} theme`,exact:true}).click();
      assert.equal(await normal.getAttribute("aria-pressed"),"true");
      assert.equal(await page.locator("html").getAttribute("data-skin"),theme.id);
    }
    await page.reload({waitUntil:"commit"});
    await page.locator('section[aria-label="Your Karma journey"] [href="/theme-art/characters/today-skar-scout.webp"], section[aria-label=\"Your Karma journey\"] img[src="/theme-art/characters/today-skar-scout.webp"]').first().waitFor();
    await settings();
    assert.equal(await normal.getAttribute("aria-pressed"),"true");
    await gymChoice.click();await page.reload({waitUntil:"commit"});await hero.waitFor({state:"visible"});
    if(name==="mobile") {
      const button=page.locator("section[aria-label=\"Your Karma journey\"] .field-art-button");
      await button.focus();await button.press("Enter");await button.getByRole("status").getByText("One more rep. Nice form!").waitFor();
      await page.getByRole("navigation",{name:"Karma tabs"}).getByRole("button",{name:"Focus",exact:true}).click();
      await page.locator('.field-focus-stage [data-workout="sleeping"]').waitFor({state:"visible"});
      if(process.env.KARMA_UI_EVIDENCE) await page.screenshot({path:process.env.KARMA_UI_EVIDENCE+"/mobile-focus.png"});
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,"no horizontal overflow");
    assert.deepEqual(errors,[]);await page.close();
    console.log("PASS",name,"actual dashboard: Gym default, Normal/Gym restore, palettes independent, rendered geometry, reduced motion");
  }
}finally{await browser.close();server.close();}
