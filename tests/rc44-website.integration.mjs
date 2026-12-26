import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {Pool} from 'pg';
const origin = new URL(process.env.KARMA_TEST_ORIGIN);
const db = new URL(process.env.KARMA_TEST_DATABASE_URL);
assert.equal(origin.hostname,'127.0.0.1');assert.equal(db.hostname,'127.0.0.1');assert.equal(db.pathname,'/karma_test');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const pool=new Pool({connectionString:db.href});
const username='scenes'+randomUUID().slice(0,8);
try{
  const context=await browser.newContext({baseURL:origin.origin,viewport:{width:1366,height:900}});
  const result=await context.request.post('/api/auth/signup',{data:{username,password:randomUUID()+'Aa1!'}});
  assert.equal(result.status(),200);
  const page=await context.newPage();
  await page.goto('/dashboard');
  page.setDefaultTimeout(10000);
  const appearance=page.locator('details.desktop-appearance').first();
  await appearance.locator('summary').click();
  const toggle=page.getByRole('button',{name:'Ambient wallpaper',exact:true});
  if(await toggle.getAttribute('aria-pressed')==='true')await toggle.click();
  assert.match(await page.locator('html').evaluate(el=>getComputedStyle(el).getPropertyValue('--field-scene')),/^none$/);
  const themes=JSON.parse(await readFile('src/app/components/themes.json','utf8'));
  for(const theme of themes){
    await page.getByRole('button',{name:theme.name+', '+theme.mode+' theme',exact:true}).click();
    assert.equal(await toggle.getAttribute('aria-pressed'),'true');
    const image=await page.locator('.desktop-workspace').evaluate(async(el,path)=>{
      const style=getComputedStyle(el).backgroundImage;
      const img=new Image();img.src=path;await img.decode();return {style,loaded:img.naturalWidth>0};
    },theme.scene);
    assert.ok(image.style.includes(theme.scene));assert.equal(image.loaded,true);
    assert.equal(await page.locator(".field-desktop-scene").evaluate(el=>getComputedStyle(el).backgroundRepeat.split(",").every(layer=>layer.trim()==="no-repeat")), true);
  }
  await appearance.locator('summary').click();
  await page.screenshot({path:'/tmp/karma-rc44-ui/website.png'});
  console.log('PASS all 21 website theme scenes decode and apply; selecting a theme restores its scenery after wallpaper was off.');
}finally{await browser.close();await pool.query('DELETE FROM "User" WHERE username=$1',[username]);await pool.end();}
