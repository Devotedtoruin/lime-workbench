// Optional production smoke test. Only this process's loopback server and throwaway
// browser profile are used. No dependency on a running dev server or example account.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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

function seed(count) {
  const state = defaultState(), date = todayKey();
  state.soundOn = false;
  for (let i = 1; i <= count; i++) {
    state.todos.push({ id: i, date, text: `任务 ${i} ${'核实变高行排列与换行'.repeat(i % 5)}` });
    state.ledger.push({ id: i, date, note: `账目 ${i}`, cat: '交通', type: 'expense', amount: i });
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
  const size = width => send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 860 });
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
  assert.equal(await evaluate(`document.querySelectorAll('.role-switcher button[aria-pressed]').length`), ROLE_IDS.length);
  // Apply the default frame without importing links into the disposable task/ledger fixture.
  const role = await evaluate(`document.querySelector('.role-switcher button[aria-pressed=true] strong').textContent.trim()`);
  if (await evaluate(`document.querySelector('.role-seed-check input').checked`)) await click('.role-seed-check input');
  await click('.role-switcher-actions .btn-primary');
  await wait('!document.querySelector(".role-switcher")');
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
  const setData = n => evaluate(`localStorage.setItem('${STORAGE_KEY}',${JSON.stringify(seed(n))})`);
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
    if (!offlinePages.has(page)) await navigate(page);
    if (page === 'home') {
      assert.equal(await evaluate(`document.querySelector('.role-trigger-btn span').textContent.trim()`), role);
      assert.equal(await evaluate(`!!document.querySelector('.role-switcher')`), false, 'role prompt returned after reload');
    }
  }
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
