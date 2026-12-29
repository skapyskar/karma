import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? '/home/aayushdwivedi/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome', headless: true });
try {
  const css = await readFile('src/app/globals.css', 'utf8');
  const dashboard = await readFile('mobile/Dashboard.tsx', 'utf8');
  const assistant = await readFile('src/app/dashboard/components/VoiceAssistantDock.tsx', 'utf8');
  assert.match(dashboard, /<div className="assistant-settings-page"[^>]*ref=\{setAssistantSettings\}\s*\/>/s);
  assert.match(dashboard, /<VoiceAssistantDock[^>]*settingsContainer=\{assistantSettings\}/s);
  assert.match(assistant, /createPortal\([\s\S]*?<div className="mobile-chat-settings">[\s\S]*?<\/div>, settingsContainer\)/);
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }, { width: 390, height: 480 }]) {
    const page = await browser.newPage({ viewport });
    await page.setContent(`<style>*{box-sizing:border-box}body{margin:0}</style><main class="mobile-dashboard field-workspace"><header class="mobile-top">Karma</header><section class="mobile-screen" data-view="settings"><h1>Assistant settings</h1><div class="assistant-settings-page"><div class="mobile-chat-settings">${Array.from({length: 35}, (_,i)=>`<p>Setting ${i}</p>`).join('')}<button id="last">Last setting</button></div></div></section><nav class="mobile-nav">Navigation</nav></main>`);
    await page.addStyleTag({ content: css });
    const metrics = await page.evaluate(() => {
      const tray = document.querySelector('.mobile-chat-settings');
      const screen = document.querySelector('.mobile-screen');
      const nav = document.querySelector('.mobile-nav');
      screen.scrollTop = screen.scrollHeight;
      return { maxHeight: getComputedStyle(tray).maxHeight, overflow: getComputedStyle(tray).overflowY, screenHeight: screen.clientHeight, scrollHeight: screen.scrollHeight, lastBottom: document.querySelector('#last').getBoundingClientRect().bottom, screenBottom: screen.getBoundingClientRect().bottom, navTop: nav.getBoundingClientRect().top };
    });
    assert.equal(metrics.maxHeight, 'none'); assert.equal(metrics.overflow, 'visible');
    assert.ok(metrics.screenHeight > viewport.height * .65, JSON.stringify(metrics));
    assert.ok(metrics.scrollHeight > metrics.screenHeight);
    assert.ok(metrics.lastBottom <= metrics.screenBottom + 1, JSON.stringify(metrics));
    assert.ok(metrics.screenBottom <= metrics.navTop + 1, JSON.stringify(metrics));
    console.log(JSON.stringify({ viewport, ...metrics }));
    await page.close();
  }
} finally { await browser.close(); }
