import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRenderer, createSSRApp, h, markRaw, nextTick, ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { renderToString } from 'vue/server-renderer';
import { rowOffsets, visibleRange, anchoredScrollTop } from '../js/virtual-list.js';

// Compile just this SFC in memory so the tests exercise the real slot/TransitionGroup output.
const file = new URL('../src/components/VirtualList.vue', import.meta.url);
const { descriptor } = parse(await readFile(file, 'utf8'), { filename: file.pathname });
const script = compileScript(descriptor, { id: 'virtual-list', inlineTemplate: true });
const code = script.content.replace(/from ['"]([^'"]+)['"]/g, (_, specifier) =>
  `from '${specifier.startsWith('.') ? new URL(specifier, file).href : import.meta.resolve(specifier)}'`);
const VirtualList = (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;

async function renderList(count, maxHeight = 600) {
  const items = Array.from({ length: count }, (_, index) => ({ id: index + 1 }));
  const app = createSSRApp({
    render: () => h(VirtualList, { items, tag: 'ul', listClass: 'task-list', maxHeight }, {
      default: ({ index }) => h('li', { 'data-vlist-index': index }, String(index))
    })
  });
  const warnings = [];
  app.config.warnHandler = msg => warnings.push(msg);
  const html = (await renderToString(app)).replace(/<!--.*?-->/g, '');
  assert.deepEqual(warnings, []);
  assert.match(html, /<ul[^>]*task-list[^>]*>(?:<li[^>]*>\d+<\/li>)+<\/ul>/);
  return html;
}

test('80 rows render as direct children; 81 rows use a bounded CSS viewport and fewer nodes', async () => {
  const flat = await renderList(80);
  assert.equal(flat.match(/<li /g).length, 80);
  const virtual = await renderList(81);
  assert.match(virtual, /max-height:600px/);
  assert.ok(virtual.match(/<li /g).length < 81);
  assert.match(await renderList(81, '50vh'), /max-height:50vh/);
});

test('scrollToIndex targets the actual slotted row across threshold changes and long jumps', async t => {
  // A small host with explicit row measurements; this checks Vue refs and scheduling, not browser layout.
  const reached = [];
  const node = tag => markRaw({
    tag, nodes: [], scrollTop: 0, clientWidth: 360, clientHeight: 600,
    get children() { return this.nodes.filter(n => n.tag); },
    classList: { contains: () => false },
    getBoundingClientRect() { return { height: this.index % 4 ? 150 : 900 }; },
    scrollIntoView(options) { reached.push([this.index, options.block]); }
  });
  function remove(child) {
    const siblings = child.parent.nodes;
    siblings.splice(siblings.indexOf(child), 1);
    child.parent = null;
  }
  const renderer = createRenderer({
    createElement: node, createText: () => node(), createComment: () => node(),
    setText() {}, setElementText() {}, patchProp(el, key, old, value) { el[key] = value; },
    parentNode: el => el.parent, nextSibling: el => el.parent.nodes[el.parent.nodes.indexOf(el) + 1],
    remove, insert(child, parent, anchor) {
      if (child.parent) remove(child);
      child.parent = parent;
      parent.nodes.splice(anchor ? parent.nodes.indexOf(anchor) : parent.nodes.length, 0, child);
    }
  });
  globalThis.window = { innerHeight: 700 };
  const count = ref(80), list = ref(null);
  const app = renderer.createApp({
    render: () => h(VirtualList, {
      ref: list, tag: 'ul', items: Array.from({ length: count.value }, (_, i) => ({ id: i + 1 }))
    }, { default: ({ index }) => h('li', { index }) })
  });
  t.after(() => { app.unmount(); delete globalThis.window; });
  app.mount(node('main'));
  for (const n of [80, 81, 80, 2000]) {
    count.value = n;
    await nextTick();
    for (const i of [n - 1, Math.floor(n / 2), 0]) {
      const row = await list.value.scrollToIndex(i);
      assert.equal(row.parent?.tag, 'ul', `rows=${n}, index=${i}`);
      assert.deepEqual(reached.pop(), [i, i % 4 ? 'nearest' : 'start']);
    }
  }
  await Promise.all([list.value.scrollToIndex(10), list.value.scrollToIndex(1501)]);
  await list.value.scrollToIndex(2000);
  assert.deepEqual(reached, [[1501, 'nearest']]);
});

test('measurements follow keys, including tall expanded rows, row gaps and reordered lists', () => {
  const sizes = new Map([['large', 900], ['short', 40.5]]);
  const offsets = rowOffsets(['short', 'large', 'new'], sizes, 60, 8);
  assert.deepEqual(offsets, [0, 48.5, 956.5, 1016.5]);
  assert.deepEqual(rowOffsets(['large', 'new', 'short'], sizes, 60, 8), [0, 908, 976, 1016.5]);
  assert.deepEqual(visibleRange(offsets, 160, 600, 0), { start: 1, end: 2 });
  assert.deepEqual(visibleRange(offsets, 160, 600, 1), { start: 0, end: 3 });
});

test('every item stays reachable with bounded overscan, including after filtering at the bottom', () => {
  const keys = Array.from({ length: 5000 }, (_, index) => index);
  const sizes = new Map(keys.map(i => [i, i % 13 === 0 ? 800 : 60 + i % 100]));
  const offsets = rowOffsets(keys, sizes, 60, 8);
  for (const i of keys) {
    const { start, end } = visibleRange(offsets, offsets[i], 600, 6);
    assert.ok(start <= i && i < end);
    assert.ok(end - start <= 23);
    assert.ok(end === keys.length || offsets[end] >= offsets[i] + 600);
  }
  const shorter = rowOffsets(keys.slice(0, 81), sizes, 60, 8);
  const tail = visibleRange(shorter, offsets.at(-1), 600, 6);
  assert.equal(tail.end, 81);
  assert.ok(shorter[tail.start] <= shorter.at(-1) - 600);
  assert.deepEqual(visibleRange([0], 500, 600, 6), { start: 0, end: 0 });
});

test('measurement changes above the viewport preserve position within a row or pin the end', () => {
  const before = [0, 100, 200, 300, 400];
  const after = [0, 190, 300, 400, 900];
  assert.equal(anchoredScrollTop(before, after, 120, 150), 210);
  assert.equal(anchoredScrollTop(before, after, 250, 150), 750);
  assert.equal(anchoredScrollTop(after, before, 750, 150), 250);
  assert.equal(anchoredScrollTop(before, after, 0, 600), 0);
});
