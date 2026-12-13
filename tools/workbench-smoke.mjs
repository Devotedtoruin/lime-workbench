// Optional production smoke test. Only this process's loopback server and throwaway
// browser profile are used. No dependency on a running dev server or example account.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultState, parseBackup } from '../js/state.js';
import { todayKey } from '../js/core.js';
import { STORAGE_KEY } from '../js/storage.js';
import { ALL_NAV_PAGES, ROLE_IDS } from '../js/roles.js';

// Verify the actual view, not just the query string or a greeting that varies by role/time.
const viewMarkers = {
  home: '.home .role-trigger-btn', todo: '.task-list', projects: '.projects-page',
  study: '.focus-hero', standup: '.standup-page', calendar: '.cal-grid',
  bookmarks: '.bookmarks-page', notes: '.notes-page', toolbox: '.toolbox-page',
  ledger: '.ledger-list', habits: '.habit-columns', sport: '.sport-form',
  weather: '.weather-hero', me: '.settings-nav'
};
assert.deepEqual(Object.keys(viewMarkers).sort(), [...ALL_NAV_PAGES].sort(), 'Missing smoke view markers');

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const shots = process.env.LIME_SMOKE_SHOTS === '1' ? mkdtempSync(join(tmpdir(), 'lime-smoke-shots-')) : null;
if (shots) console.log('Screenshots:', shots);
const scope = '/lime-workbench/';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const files = new Map();
for (const path of readdirSync(dist, { recursive: true })) {
  if (Object.hasOwn(types, extname(path))) files.set(scope + path.replaceAll('\\', '/'), join(dist, path));
}
assert.ok(files.has(scope + 'sw.js'), 'Run npm run build first');
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  const file = files.get(path === scope ? scope + 'index.html' : path);
  if (!file) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': types[extname(file)] + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(readFileSync(file));
});

async function until(fn, what, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await fn();
    if (value) return value;
    await delay(35);
  }
  throw new Error(`Timed out: ${what}`);
}

async function connect(profile) {
  const port = await until(() => {
    try { return Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); }
    catch { return 0; }
  }, 'browser startup', 15000);
  const page = await until(async () => {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return targets.find(t => t.type === 'page' && t.url === 'about:blank');
  }, 'isolated tab');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await once(ws, 'open');
  const waiting = new Map(), errors = [];
  let id = 0;
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.method === 'Runtime.exceptionThrown') {
      const e = msg.params.exceptionDetails;
      errors.push(e.exception?.description || e.text);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map(a => a.description || a.value).join(' '));
    }
    if (msg.id && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const key = ++id;
    const timer = setTimeout(() => { waiting.delete(key); reject(new Error(`CDP: ${method}`)); }, 12000);
    waiting.set(key, msg => {
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    });
    ws.send(JSON.stringify({ id: key, method, params }));
  });
  return { ws, errors, send };
}

function seed(count, includeHistory = false) {
  const state = defaultState(), date = todayKey();
  state.soundOn = false;
  for (let i = 1; i <= count; i++) {
    state.todos.push({ id: i, date, text: `任务 ${i} ${'核实变高行排列与换行'.repeat(i % 5)}` });
    state.ledger.push({ id: i, date, note: `账目 ${i}`, cat: '交通', type: 'expense', amount: i });
  }
  if (includeHistory) {
    const previous = new Date();
    previous.setDate(0);
    const date = todayKey(previous);
    state.todos.push({ id: count + 1, date, text: '跨月核对任务' });
    state.ledger.push({ id: count + 1, date, note: '跨月核对流水', cat: '交通', type: 'expense', amount: 42 });
  }
  return JSON.stringify(parseBackup(JSON.stringify(state)));
}

async function smoke({ send, errors }, base) {
  const evaluate = async expression => {
    const value = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description || expression);
    return value.result.value;
  };
  const wait = expression => until(() => evaluate(expression), expression);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const key = async (key, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, modifiers });
  };
  const size = width => send('Emulation.setDeviceMetricsOverride', {
    width, height: width === 320 ? 640 : width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 860
  });
  const frame = () => evaluate('new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  const fill = (selector, value) => evaluate(`(()=>{const field=document.querySelector(${JSON.stringify(selector)});
    field.value=${JSON.stringify(value)};field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const onScreen = selector => `(()=>{const el=document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;const r=el.getBoundingClientRect();
    return r.width>0 && r.top>=0 && r.bottom<=innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`;
  async function fits(page) {
    await frame();
    const [width, content] = await evaluate('[innerWidth, document.documentElement.scrollWidth]');
    assert.ok(content <= width, `${page} at ${width}px overflows to ${content}px`);
  }
  async function capture(name) {
    if (!shots) return;
    await evaluate(`(async()=>{
      await document.fonts.ready;
      if (document.visibilityState !== 'visible' || document.fonts.status !== 'loaded') throw Error('Page not visible or fonts loading');
      await Promise.all([...document.images].filter(i=>i.getClientRects().length && i.getBoundingClientRect().top<innerHeight).map(i=>i.decode()));
    })()`);
    await frame();
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'), { flag: 'wx' });
  }
  async function checkHome(width) {
    await size(width);
    await fits('home');
    if (width <= 860) {
      const left = await evaluate(`document.querySelector('.home').getBoundingClientRect().left`);
      assert.equal(left, 16, `Desktop rail still reserves ${left - 16}px on a ${width}px viewport`);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.rail')).visibility`), 'hidden',
        'Closed drawer overlaps content when switching to mobile');
    }
    assert.equal(await evaluate(`!!document.querySelector('.role-switcher')`), false, 'unexpected role prompt');
    for (const selector of ['.omnibox-input', '.block-tasks .panel-title', '.block-tasks .empty, .block-tasks .agenda-row']) {
      await wait(onScreen(selector));
    }
    await evaluate(`Promise.all(document.querySelector('.home').getAnimations().map(a => a.finished.catch(() => {}))).then(()=>true)`);
    const position = await evaluate(`Math.round(document.querySelector('.block-tasks .panel-title').getBoundingClientRect().top)`);
    console.log(`Home ${width}px: quick entry + daily tasks visible, title y=${position}px`);
  }
  const offlinePages = new Set();
  const navigate = async page => {
    const url = base + '?page=' + page;
    const result = await send('Page.navigate', { url });
    assert.ok(!result.errorText, `${page}: ${result.errorText}`);
    await until(() => evaluate(`location.href === '${url}' && document.readyState === 'complete' &&
      !!document.querySelector('#mainContent h1')?.textContent.trim() &&
      !!document.querySelector('#mainContent ${viewMarkers[page]}')`).catch(() => false), `load ${page} (${viewMarkers[page]})`);
    await until(() => evaluate('document.documentElement.scrollWidth <= innerWidth'), `horizontal overflow: ${page}`);
    if (!server.listening) {
      assert.ok(await evaluate('!navigator.onLine && !!navigator.serviceWorker.controller'), `not SW-controlled offline: ${page}`);
      offlinePages.add(page);
    }
  };
  async function wrap(selector) {
    const controls = `Array.from(document.querySelector('${selector}').querySelectorAll('a[href],button,input,textarea,select'))
      .filter(e=>e.tabIndex>=0 && !e.matches(':disabled') && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')`;
    await evaluate(`${controls}.at(-1).focus()`);
    await key('Tab');
    assert.equal(await evaluate(`${controls}[0] === document.activeElement`), true, `Tab: ${selector}`);
    await key('Tab', 8);
    assert.equal(await evaluate(`${controls}.at(-1) === document.activeElement`), true, `Shift+Tab: ${selector}`);
  }
  async function bottom(n) {
    await evaluate(`{const v=document.querySelector('.virtual-scroll-viewport');v.scrollTop=v.scrollHeight;}`);
    await wait(`(()=>{const v=document.querySelector('.virtual-scroll-viewport'), row=v.querySelector('[data-vlist-index="${n-1}"]');
      if (!row) return false;
      const space=parseFloat(getComputedStyle(row.parentElement).paddingBottom);
      return Math.abs(row.getBoundingClientRect().bottom+space-v.getBoundingClientRect().bottom)<2;})()`).catch(async error => {
      const info = await evaluate(`(()=>{const v=document.querySelector('.virtual-scroll-viewport'), rows=[...v.querySelectorAll('li[data-vlist-index]')];
        const last=rows.at(-1);return {page:location.search, top:v.scrollTop, height:v.scrollHeight, viewport:v.clientHeight,
        last:last?.dataset.vlistIndex, count:last?.getAttribute('aria-setsize'), bottomGap:v.getBoundingClientRect().bottom-last?.getBoundingClientRect().bottom,
        padding:last && getComputedStyle(last.parentElement).paddingBottom};})()`);
      throw new Error(JSON.stringify(info), { cause: error });
    });
    const rendered = await evaluate(`document.querySelectorAll('[data-vlist-index]').length`);
    assert.ok(rendered > 0 && rendered < n, `window contains ${rendered}/${n} rows`);
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await size(1440);
  await navigate('home');
  for (const width of [1440, 320, 390]) {
    await checkHome(width);
    await capture(`today-${width}`);
  }
  await click('.home .role-trigger-btn');
  await wait('!!document.querySelector(".role-switcher")');
  assert.equal(await evaluate(`document.querySelectorAll('.role-switcher button[aria-pressed]').length`), ROLE_IDS.length);
  // Change the role explicitly, without importing websites into the task/ledger fixture.
  await click('.role-switcher button[aria-pressed=false]');
  const role = await evaluate(`document.querySelector('.role-switcher button[aria-pressed=true] strong').textContent.trim()`);
  assert.equal(await evaluate(`document.querySelector('.role-seed-check input').checked`), false);
  await evaluate(`document.querySelector('.role-hub-card button').scrollIntoView({block:'center',behavior:'instant'})`);
  await click('.role-hub-card button');
  await wait('document.activeElement.matches(".role-switcher button[aria-pressed=true]")');
  await wait(onScreen('.role-switcher-actions .btn-primary'));
  await click('.role-switcher-actions .btn-primary');
  await wait('!document.querySelector(".role-switcher")');
  await size(1440);
  await until(() => evaluate('!!navigator.serviceWorker.controller'), 'service worker activation', 15000);
  const cached = await evaluate(`(async()=>{
    const keys = await caches.keys();
    const cache = await caches.open(keys[0]);
    return (await cache.keys()).map(req => new URL(req.url).pathname);
  })()`);
  const required = [...files.keys()].filter(path => /\.(js|css)$/.test(path) && path !== scope + 'sw.js');
  required.push(scope + 'index.html', scope + 'assets/brand.svg', scope + 'assets/icons/timer.svg', scope + 'assets/img/sun.png');
  assert.deepEqual(required.filter(path => !cached.includes(path)), [], 'Missing precached resources');
  assert.equal(await evaluate('performance.getEntriesByType("resource").some(r=>r.name.includes("TodoView-"))'), false);
  const setData = (n, history = false) => evaluate(`localStorage.setItem('${STORAGE_KEY}',${JSON.stringify(seed(n, history))})`);
  await setData(81);
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  server.close();
  server.closeAllConnections();
  console.log(`SW installed: ${cached.length} responses; origin stopped, HTTP cache disabled`);
  await navigate('todo');
  await click('.subtask-toggle-btn');
  await wait('!!document.querySelector(".inline-subtasks")');
  await bottom(81);
  await evaluate('document.activeElement.blur()');
  for (let n = 0; n < 81; n++) await key('ArrowDown');
  await wait('document.activeElement.dataset.vlistIndex === "80"');
  await key('e');
  await wait('document.activeElement.matches("[aria-labelledby=task-dialog-title] input[autofocus]")');
  await click('[aria-labelledby=task-dialog-title] .modal-actions .btn-danger-text');
  await wait('document.activeElement.matches(".confirm-modal button")');
  await wrap('.confirm-modal');
  await key('Escape');
  await wait('document.activeElement.dataset.vlistIndex === "80" && !document.querySelector("[role=dialog]")');
  await click('.topbar-mini[title^="休息"]');
  await wait('!!document.activeElement.closest(".break-overlay")');
  await key('Escape');
  await wait(`document.activeElement.matches('.topbar-mini[title^="休息"]') && !document.querySelector('.break-overlay')`);
  await click('.command-trigger');
  await wait('!!document.activeElement.closest(".command-overlay")');
  await key('Delete');
  await key('Escape');
  await wait('document.activeElement.matches(".command-trigger")');
  console.log('Desktop: expanded row, 81-row keyboard navigation, confirm, break, command OK');
  await size(390);
  for (const trigger of ['.menu-btn', '.mobile-tab[aria-controls=workbench-rail]']) {
    await click(trigger);
    await wait('!!document.activeElement.closest(".rail.is-mobile-open")');
    await wrap('.rail.is-mobile-open');
    await key('Delete');
    await key('Escape');
    await wait(`document.activeElement.matches('${trigger}')`);
  }
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('${STORAGE_KEY}')).todos.length`), 81);
  await bottom(81);
  await evaluate(`document.querySelector('[data-vlist-index="80"]').focus()`);
  await key('Delete');
  await wait('document.querySelectorAll(".virtual-flat-list > li").length === 80 && document.activeElement.dataset.vlistIndex === "79"');
  await setData(240);
  await navigate('ledger');
  await bottom(240);
  await navigate('todo');
  await bottom(240);
  await setData(80);
  await navigate('ledger');
  await wait('document.querySelectorAll(".ledger-list > li").length === 80');
  await navigate('todo');
  await wait('document.querySelectorAll(".task-list > li").length === 80');
  console.log('Mobile: both drawer triggers, Tab wrap, 80/81/240-row lists OK');
  for (const page of ALL_NAV_PAGES) {
    await size(390);
    await navigate(page);
    if (page === 'home') {
      assert.equal(await evaluate(`document.querySelector('.role-trigger-btn span').textContent.trim()`), role);
      await checkHome(390);
      await capture('filled-390');
    }
    for (const width of [320, 1024, 1440, 390]) {
      await size(width);
      await fits(page);
      if (page === 'toolbox') {
        const count = await evaluate(`document.querySelectorAll('.group-tab').length`);
        assert.ok(count >= 5);
        for (let i = 0; i < count; i++) {
          await evaluate(`document.querySelectorAll('.group-tab')[${i}].click()`);
          await fits(`toolbox group ${i}`);
        }
      }
    }
    if (page === 'me') {
      for (const id of ['role', 'identity', 'goals', 'ai', 'data', 'appearance']) {
        await click(`.settings-nav [aria-controls="settings-${id}"]`);
        await wait(`document.querySelector('#settings-${id}').getClientRects().length &&
          [...document.querySelectorAll('section[id^=settings-]')].filter(s=>s.getClientRects().length).length===1`);
        await fits(`settings ${id}`);
      }
      await evaluate(`Array.from(document.querySelectorAll('.theme-btn')).find(b=>b.textContent.trim()==='深色').click()`);
      await wait(`document.documentElement.dataset.theme==='dark'`);
    }
  }
  console.log('14 views, toolbox groups at 320/390/1024/1440px; settings sections and dark theme OK');

  await setData(0);
  await navigate('notes');
  await click('.notes-page .head-actions button');
  await wait(`document.activeElement.matches('.title-input') && ${onScreen('.title-input')}`);
  await fill('.title-input', '验收草稿');
  await fill('.md-textarea', '正文未丢失');
  await fill('.list-search input', '无匹配');
  await click('.mobile-tab:first-child');
  await wait(`!!document.querySelector('.home .role-trigger-btn')`);
  const disk = () => evaluate(`JSON.parse(localStorage.getItem('${STORAGE_KEY}'))`);
  assert.equal((await disk()).notes[0].body, '正文未丢失');
  const historySize = await evaluate('history.length');
  await click('.mobile-tab[aria-current=page]');
  assert.equal(await evaluate('history.length'), historySize);
  await click('.menu-btn');
  await wait('!!document.querySelector(".rail.is-mobile-open")');
  await evaluate('history.back()');
  await wait(`!!document.querySelector('.notes-page') && !document.querySelector('.rail.is-mobile-open')`);
  assert.equal(await evaluate(`document.querySelector('.title-input').value`), '验收草稿');

  async function command(text) {
    await click('.command-trigger');
    await wait(`document.activeElement.matches('.command-row input')`);
    await fill('.command-row input', text);
  }
  await command('午饭28元；喝水6000ml');
  await key('Enter');
  await key('Enter');
  await wait(`document.querySelector('.command-row input')?.value==='喝水6000ml'`);
  await fill('.command-row input', '喝水600ml');
  await key('Enter');
  await wait(`!document.querySelector('.command-overlay')`);
  const saved = await disk();
  assert.deepEqual(saved.ledger.map(row => row.amount), [28]);
  assert.deepEqual(Object.values(saved.water).flat().map(row => row.ml), [600]);
  console.log('Mobile: draft focus, save on exit, Back and retry without duplicate writes OK');

  const water = '[aria-label="饮水量（毫升）"]';
  for (const expected of ['250', '310']) {
    await command('喝水');
    await key('Enter');
    await wait(`document.activeElement.matches('${water}') && ${onScreen(water)}`);
    assert.equal(await evaluate('document.activeElement.value'), expected);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', windowsVirtualKeyCode: 13, autoRepeat: true });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', windowsVirtualKeyCode: 13 });
    await frame();
    assert.deepEqual((await disk()).water, saved.water);
    await fill(water, '310');
  }
  await setData(0);
  await navigate('home');
  await fill('.omnibox-input', '午饭28元；喝水300ml');
  await click('.omnibox-help-btn');
  await key('Enter');
  assert.equal((await disk()).ledger.length, 0);
  await click('.omnibox-help-btn');
  await fill('.omnibox-input', '待办 写周报');
  await click('.omnibox-submit');
  await wait(`!!document.querySelector('.q-check')`);
  assert.equal((await disk()).todos[0].text, '写周报');
  await click('.q-head-actions button');
  await fill('.q-quick-input', '象限草稿');
  await click('.q-check');
  await wait(`document.querySelector('.block-tasks .empty') && document.querySelector('.q-quick-input')?.value === '象限草稿'`);
  await click('.block-links [aria-label="新建链接"]');
  await fill('[aria-label="链接名称"]', '未保存链接');
  await click('.home > .blocks-toolbar button');
  const toggleLinks = () => evaluate(`[...document.querySelectorAll('.customizer-chips button')].find(b=>b.textContent.includes('常用链接')).click()`);
  await toggleLinks();
  await wait(`!document.querySelector('.block-links')`);
  await toggleLinks();
  await wait(`document.querySelector('[aria-label="链接名称"]')?.value === '未保存链接'`);
  await fill('.omnibox-input', '午餐32元');
  await click('.omnibox-ai-btn');
  await wait(`!!document.querySelector('.ai-tray-title button')`);
  await click('.ai-tray-title button');
  await wait(`document.querySelector('#settings-ai')?.getClientRects().length && document.activeElement.matches('#settings-ai h2')`);
  assert.equal((await disk()).ledger.length, 0);
  console.log('Prefill focus, held Enter, hidden commands, matrix/link drafts, direct AI settings OK');

  await setData(240, true);
  await navigate('home');
  for (const [query, row] of [['跨月核对任务', '.task-list > li.is-focused'], ['跨月核对流水', '.ledger-list > li.is-highlighted']]) {
    await command(query);
    await wait(`!!document.querySelector('.result-row')`);
    await click('.result-row');
    await wait(onScreen(`${row}[data-entity-id="241"]`));
    await evaluate('history.back()');
    await wait(`!!document.querySelector('.home .role-trigger-btn')`);
  }
  await evaluate(`localStorage.setItem('lime-blocks-layout-v2',JSON.stringify([{id:'links',span:12},{id:'tasks',span:6}]))`);
  await navigate('home');
  await wait(`!!document.querySelector('.blocks > .block-links.span-12:first-child + .block-tasks.span-6')`);
  assert.equal(await evaluate(`document.documentElement.dataset.theme`), 'dark');
  console.log('Off-screen task, prior-month ledger, earlier customized layout and theme reload OK');
  assert.deepEqual(offlinePages, new Set(ALL_NAV_PAGES));
  assert.deepEqual(errors, []);
  console.log(`All ${offlinePages.size} pages accessible offline; role retained; no uncaught page exceptions`);
}

const exe = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const parent = resolve(tmpdir());
const profile = mkdtempSync(join(parent, 'lime-smoke-'));
let browser, session;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = spawn(exe, ['--headless=new', '--disable-gpu', '--disable-background-networking',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--remote-debugging-port=0',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  await once(browser, 'spawn');
  session = await connect(profile);
  await smoke(session, `http://127.0.0.1:${server.address().port}${scope}`);
} catch (error) {
  if (session?.errors.length) console.error(session.errors.slice(0, 3));
  throw error;
} finally {
  if (session) {
    await session.send('Browser.close').catch(() => {});
    session.ws.close();
  }
  if (browser?.pid && browser.exitCode === null && !browser.signalCode) {
    if (!session) browser.kill();
    await once(browser, 'exit');
  }
  if (server.listening) server.close();
  if (dirname(resolve(profile)) === parent && /^lime-smoke-[a-zA-Z0-9]{6}$/.test(basename(profile))) {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
