import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { build } from 'vite';
import { verifyThemeMeta } from '../tools/gen-theme-meta.mjs';
import config from '../vite.config.js';

const root = new URL('../', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');

test('manifest declares the fields Chrome requires to offer installation', async () => {
  const m = JSON.parse(await read('public/manifest.webmanifest'));
  assert.ok(m.name && m.name.length > 0);
  assert.ok(m.short_name && m.short_name.length > 0);
  assert.equal(m.display, 'standalone');
  assert.ok(m.start_url, 'start_url is required for installability');
  assert.ok(m.theme_color, 'theme_color is used by the OS title bar');
  assert.ok(m.background_color, 'background_color prevents a white flash on launch');
});

test('manifest ships 192 and 512 PNG icons, both any and maskable', async () => {
  const m = JSON.parse(await read('public/manifest.webmanifest'));
  const icons = m.icons || [];
  // Chrome will not offer installation without a 192 and a 512 PNG. An SVG alone does not count.
  const png = icons.filter(i => i.type === 'image/png');
  for (const size of ['192x192', '512x512']) {
    assert.ok(png.some(i => i.sizes === size && i.purpose === 'any'), `missing ${size} any`);
    assert.ok(png.some(i => i.sizes === size && i.purpose === 'maskable'), `missing ${size} maskable`);
  }
});

test('manifest and its icons live in public/ so Vite copies them unhashed', async () => {
  const m = JSON.parse(await read('public/manifest.webmanifest'));
  for (const icon of m.icons) {
    const info = await stat(new URL(`public/${icon.src}`, root));
    assert.ok(info.size > 0, `${icon.src} is empty`);
  }
});

test('the built dist keeps the manifest and icons at stable, unhashed URLs', async (t) => {
  // `npm test` runs before `npm run build` in CI, so dist/ may not exist yet. Skip rather than
  // fail: this assertion protects the build output, and it runs locally after a build.
  const distIndex = new URL('dist/index.html', root);
  try {
    await stat(distIndex);
  } catch {
    t.skip('dist/ not built yet');
    return;
  }
  // The manifest's icon paths are relative to itself. Vite hashes assets by default, which
  // would move it to /assets/manifest-<hash>.webmanifest and break every icon path.
  const html = await read('dist/index.html');
  assert.match(html, /<link rel="manifest" href="manifest\.webmanifest">/,
    'manifest URL must stay literal');
  const m = JSON.parse(await read('dist/manifest.webmanifest'));
  for (const icon of m.icons) {
    const info = await stat(new URL(`dist/${icon.src}`, root));
    assert.ok(info.size > 0, `dist/${icon.src} missing after build`);
  }
});

test('manifest uses relative paths so a sub-path deploy also installs', async () => {
  const m = JSON.parse(await read('public/manifest.webmanifest'));
  assert.equal(m.start_url, './', 'a leading slash breaks /repo-name/ hosting');
  assert.equal(m.scope, './');
});

test('index.html links the manifest and the iOS home-screen icon', async () => {
  const html = await read('index.html');
  assert.match(html, /rel="manifest"/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /apple-mobile-web-app-capable/);
  // Root-absolute asset paths break sub-path hosting; every href/src must be relative.
  assert.doesNotMatch(html, /(?:href|src)="\/(?!\/)/, 'root-absolute paths break sub-path deploys');
});

test('service worker is scoped, versioned and skips cross-origin requests', async () => {
  const sw = await read('public/sw.js');
  assert.match(sw, /CACHE_VERSION\s*=\s*'v\d+'/, 'cache must be versioned so releases drop old shells');
  assert.match(sw, /url\.origin !== SCOPE\.origin/, 'third-party requests must not be intercepted');
  assert.match(sw, /request\.mode === 'navigate'/, 'navigations need their own strategy');
  assert.match(sw, /skipWaiting/, 'a waiting worker delays the next release');
  assert.match(sw, /clients\.claim/);
});

test('service worker resolves shell URLs against its own scope', async () => {
  const sw = await read('public/sw.js');
  // Using SCOPE means the same worker works at / and at /lime-workbench/.
  assert.match(sw, /new URL\(p, SCOPE\)/);
});

test('service worker precaches index.html itself, not only the directory URL', async () => {
  const sw = await read('public/sw.js');
  // The offline navigation fallback reads HOME (./index.html). Caching only './' meant hosts that
  // answer './' with a redirect or a directory listing left HOME empty, so a cold offline launch
  // failed with Response.error(). index.html must therefore be part of the shell list.
  assert.match(sw, /const SHELL = \['\.\/index\.html'/);
});

const digest = bytes => `sha256-${createHash('sha256').update(bytes).digest('base64')}`;

test('a clean in-memory build precaches every emitted JS/CSS file and public icon without editing sources', async () => {
  const files = (await readdir(new URL('public/', root), { recursive: true }))
    .map(path => path.replaceAll('\\', '/')).filter(path => /\.(svg|png|js|webmanifest)$/.test(path));
  const assets = (await readdir(new URL('assets/', root), { recursive: true }))
    .filter(path => /\.(svg|png)$/.test(path)).map(path => `assets/${path.replaceAll('\\', '/')}`);
  assert.ok(assets.includes('assets/icons/timer.svg') && assets.includes('assets/brand.svg'));
  const sources = ['index.html', ...assets, ...files.map(path => `public/${path}`)];
  const snapshot = () => Promise.all(sources.map(async path => digest(await readFile(new URL(path, root)))));
  const before = await snapshot();
  // CI tests a clean checkout before dist/ exists. Run the real output hooks, without writing it.
  const { output } = await build({ logLevel: 'silent', build: { write: false } });
  assert.deepEqual(await snapshot(), before);
  const shell = output.find(file => file.fileName === 'index.html').source;
  verifyThemeMeta(shell);
  assert.match(shell, /<link rel="manifest" href="manifest\.webmanifest">/);
  assert.doesNotMatch(shell, /(?:href|src)="\//);
  assert.ok(!output.some(file => /brand-.*\.svg$/.test(file.fileName)), 'avoid a second hashed favicon');
  const worker = output.find(file => file.fileName === 'sw.js').source;
  const precache = JSON.parse(worker.match(/^self\.__LIME_PRECACHE = (.+);/)[1]);
  assert.equal(precache.html, digest(shell));
  const chunks = output.filter(file => /\.(js|css)$/.test(file.fileName) && file.fileName !== 'sw.js');
  assert.ok(chunks.some(file => file.isDynamicEntry), 'the fixture must exercise lazy imports');
  assert.deepEqual(precache.chunks, Object.fromEntries(chunks.map(file => [`./${file.fileName}`, digest(file.code ?? file.source)])));
  const images = files.filter(path => /\.(svg|png)$/.test(path)).concat(assets);
  for (const path of assets) {
    assert.equal(digest(output.find(file => file.fileName === path).source), digest(await readFile(new URL(path, root))));
  }
  assert.deepEqual(precache.images, images.sort().map(path => `./${path}`));
});

const scope = 'https://example.test/lime-workbench/';
const prefix = `lime-workbench-${encodeURIComponent(scope)}-`;
const otherPrefix = `lime-workbench-${encodeURIComponent('https://example.test/other/')}-`;
const release = { html: digest('home'), chunks: {
  './assets/index.js': digest('entry'), './assets/lazy.js': digest('view'), './assets/lazy.css': digest('style')
}, images: ['./assets/icons/timer.svg'] };

// Execute the real worker, replacing the browser lifecycle, network and CacheStorage APIs.
async function serviceWorker({ active = false, fail = '', stores = new Map(), fetchOptional, timer = setTimeout } = {}) {
  const events = {};
  const actions = [];
  const self = {
    __LIME_PRECACHE: release, registration: { scope, active },
    addEventListener: (name, listener) => { events[name] = listener; },
    skipWaiting: () => actions.push('skip'), clients: { claim: () => actions.push('claim') }
  };
  const caches = {
    keys: async () => [...stores.keys()], delete: async key => stores.delete(key),
    match: async (url, { cacheName }) => stores.get(cacheName)?.get(url),
    async open(key) {
      if (!stores.has(key)) stores.set(key, new Map());
      const cache = stores.get(key);
      return {
        async addAll(requests) {
          if (fail && requests.some(r => r.url.endsWith(fail))) throw new Error(`failed ${fail}`);
          for (const request of requests) cache.set(request.url, request);
        },
        add(request) { return this.addAll([request]); },
        async put(request, response) { cache.set(request.url, response); }
      };
    }
  };
  const fetch = async request => {
    if (!request.signal) return 'network';
    if (fetchOptional) return fetchOptional(request);
    return { url: request.url, ok: !fail || !request.url.endsWith(fail), type: 'basic' };
  };
  runInNewContext(await read('public/sw.js'), {
    self, caches, URL, Request, fetch, AbortController, setTimeout: timer, clearTimeout
  });
  return {
    actions, stores,
    lifecycle(name) {
      let work;
      events[name]({ waitUntil: promise => { work = promise; } });
      assert.ok(work, `missing waitUntil on ${name}`);
      return work;
    },
    get(path, { mode = 'cors', method = 'GET', headers = {} } = {}) {
      let response;
      const request = { url: new URL(path, scope).href, mode, method, headers: new Headers(headers) };
      events.fetch({ request, respondWith: promise => { response = promise; } });
      return response;
    }
  };
}

test('first install works offline without a second controlled load or a page message', async () => {
  const sw = await serviceWorker({ fail: 'manifest.webmanifest' });
  await sw.lifecycle('install');
  await sw.lifecycle('activate');
  assert.deepEqual(sw.actions, ['skip', 'claim']);
  for (const path of ['./', './?page=todo', './index.html?page=ledger']) {
    const home = await sw.get(path, { mode: 'navigate' });
    assert.equal(home.url, `${scope}index.html`);
    assert.equal(home.integrity, release.html);
    assert.equal(home.cache, 'reload');
  }
  for (const [path, hash] of Object.entries(release.chunks)) {
    const cached = await sw.get(path);
    assert.equal(cached.integrity, hash);
    assert.equal(cached.cache, 'default', 'immutable chunks can reuse the HTTP cache');
    assert.equal(cached.credentials, 'omit');
    assert.equal(cached.redirect, 'error');
  }
  assert.equal((await sw.get(release.images[0])).url, `${scope}assets/icons/timer.svg`);
  assert.equal(await sw.get('./manifest.webmanifest'), 'network', 'optional failure cannot block installation');
});

test('optional downloads abort on deadline; failed or opaque responses cannot be cached', async () => {
  let deadline;
  let aborted = false;
  const sw = await serviceWorker({
    timer(fn, ms) { deadline = ms; return setTimeout(fn, 0); },
    fetchOptional(request) {
      if (request.url.endsWith('.svg')) return { ok: true, type: 'opaque' };
      return new Promise((_, reject) => request.signal.addEventListener('abort', () => {
        aborted = true;
        reject(request.signal.reason);
      }, { once: true }));
    }
  });
  await sw.lifecycle('install');
  assert.ok(deadline > 0 && deadline <= 10000);
  assert.equal(aborted, true);
  assert.equal(await sw.get(release.images[0]), 'network');
  assert.equal(await sw.get('./manifest.webmanifest'), 'network');
  assert.equal((await sw.get('./assets/lazy.css')).integrity, release.chunks['./assets/lazy.css']);
});

test('failed core installation keeps the active release; activation only cleans this scope', async () => {
  const old = new Map([[`${scope}index.html`, 'previous shell']]);
  const stores = new Map([[`${prefix}v50`, old], [`${otherPrefix}v50`, new Map()], ['lime-workbench-v50', new Map()]]);
  for (const fail of ['index.html', 'lazy.js', 'lazy.css']) {
    const broken = await serviceWorker({ active: true, fail, stores });
    await assert.rejects(broken.lifecycle('install'), /failed/);
    assert.deepEqual(broken.actions, []);
    assert.equal(stores.get(`${prefix}v50`).get(`${scope}index.html`), 'previous shell');
  }
  const next = await serviceWorker({ active: true, stores });
  await next.lifecycle('install');
  assert.deepEqual(next.actions, [], 'do not replace the worker under an open tab');
  assert.ok(stores.has(`${prefix}v50`));
  await next.lifecycle('activate');
  assert.deepEqual(next.actions, ['claim']);
  assert.ok(!stores.has(`${prefix}v50`));
  assert.ok(stores.has(`${otherPrefix}v50`) && stores.has('lime-workbench-v50'));
  assert.equal((await next.get('./assets/lazy.js')).integrity, release.chunks['./assets/lazy.js']);
});

test('cross-origin, out-of-scope, API and authenticated requests bypass the worker entirely', async () => {
  const sw = await serviceWorker();
  await sw.lifecycle('install');
  for (const [path, opts] of [
    ['https://elsewhere.test/lime-workbench/assets/index.js'], ['/other/', { mode: 'navigate' }],
    ['/lime-workbench-old/index.html', { mode: 'navigate' }], ['./api/models', { mode: 'navigate' }],
    ['./v1/models'], ['./api/weather.json'], ['./assets/unknown.js'], ['./assets/index.js?private'],
    ['./', { mode: 'navigate', headers: { Authorization: 'test' } }],
    ['./assets/lazy.js', { headers: { authorization: 'test' } }], ['./assets/index.js', { method: 'POST' }]
  ]) assert.equal(sw.get(path, opts), undefined, `intercepted ${path}`);
});

test('development cleanup leaves other scopes, scripts and cache namespaces alone', async () => {
  const main = (await read('src/main.js')).replace(/^import .*;$/gm, '').replace('import.meta.env.PROD', 'false');
  const noop = () => {};
  for (const [workerScope, scriptURL, own] of [
    [scope, `${scope}sw.js`, true], [scope, `${scope}other.js`, false], ['https://example.test/', `${scope}sw.js`, false]
  ]) {
    let removed = false;
    const deleted = [];
    const serviceWorker = { getRegistration: async () => ({
      scope: workerScope, active: { scriptURL }, unregister: async () => { removed = true; }
    }) };
    const caches = { keys: async () => [`${prefix}v50`, `${otherPrefix}v50`, 'lime-workbench-v50', 'other'],
      delete: async key => deleted.push(key) };
    runInNewContext(main, { navigator: { serviceWorker }, location: new URL(scope), window: {}, document: { baseURI: scope },
      caches, URL, createApp: () => ({ mount: noop }), App: {}, applyAppearance: noop, loadAppearance: noop, initSpotlight: noop });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(removed, own);
    assert.deepEqual(deleted, [`${prefix}v50`]);
  }
});

test('dev server retires the worker even when the cached production page hides dev JS', async () => {
  const plugin = config.plugins.find(plugin => plugin.name === 'lime-retire-dev-worker');
  assert.ok(plugin, 'serve a retirement worker only in development');
  let middleware;
  plugin.configureServer({ config: { base: '/lime-workbench/' }, middlewares: { use: fn => { middleware = fn; } } });
  const request = url => {
    const headers = new Headers();
    let script;
    middleware({ method: 'GET', url }, { setHeader: (name, value) => headers.set(name, value),
      end: body => { script = body; } }, () => { script = null; });
    return { script, headers };
  };
  assert.equal(request('/other/sw.js').script, null);
  assert.equal(request('/sw.js').script, null);
  const { script, headers } = request('/lime-workbench/sw.js');
  assert.match(headers.get('Content-Type'), /javascript/);
  assert.match(headers.get('Cache-Control'), /no-store/);
  const events = {};
  const actions = [];
  const self = {
    location: new URL('sw.js', scope), registration: { scope, unregister: async () => actions.push('unregister') },
    addEventListener: (name, fn) => { events[name] = fn; }, skipWaiting: async () => actions.push('skip')
  };
  const caches = { keys: async () => [`${prefix}v50`, `${prefix}v51-hash`, `${otherPrefix}v51`, 'unrelated'],
    delete: async key => actions.push(key) };
  runInNewContext(script, { self, caches, URL });
  assert.equal(events.fetch, undefined);
  const other = { ...self, registration: { scope: 'https://example.test/lime-workbench/other/' } };
  assert.throws(() => runInNewContext(script, { self: other, caches, URL }), /scope/);
  for (const event of ['install', 'activate']) {
    let work;
    events[event]({ waitUntil: promise => { work = promise; } });
    await work;
  }
  assert.equal(actions[0], 'skip');
  assert.deepEqual(actions.slice(1).sort(), [`${prefix}v50`, `${prefix}v51-hash`, 'unregister'].sort());
});
