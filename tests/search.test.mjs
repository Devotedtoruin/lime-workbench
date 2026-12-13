import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRenderer, reactive, ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { searchAll, KIND_LABELS } from '../js/search.js';
import { resolveLocalShortcut } from '../js/command.js';

const state = {
  todos: [
    { id: 1, text: '提交周报', done: false, date: '2026-10-18', time: '18:00', tag: '文档' },
    { id: 2, text: '完成 Q4 复盘', done: true, date: '2026-10-17', time: '', tag: '项目' },
    { id: 3, text: '买菜', done: false, date: '', time: '', tag: '生活' }
  ],
  notes: [
    { id: 11, title: '周会要点', body: '下周一灰度，周四评审' },
    { id: 12, title: '灵感', body: '可以加一个专注热力图' }
  ],
  ledger: [
    { id: 21, type: 'expense', amount: 45.5, note: '打印周报', cat: '🔌 日用', date: '2026-10-15' },
    { id: 22, type: 'income', amount: 1200, note: '项目奖金', cat: '💼 收入', date: '2026-10-02' }
  ],
  reminders: [
    { id: 31, label: '喝水', text: '该喝水啦', enabled: true },
    { id: 32, label: '护眼', text: '看远处', enabled: false }
  ],
  links: [
    { id: 41, title: '项目文档', url: 'https://example.com/docs' }
  ],
  sport: [
    { id: 51, type: 'run', minutes: 32, date: '2026-10-17' }
  ]
};

const opts = { today: '2026-10-18' };

test('empty or whitespace query returns nothing', () => {
  assert.deepEqual(searchAll('', state, opts), []);
  assert.deepEqual(searchAll('   ', state, opts), []);
  assert.deepEqual(searchAll(null, state, opts), []);
});

test('searches task text and tag, case-insensitively', () => {
  const byText = searchAll('周报', state, opts);
  assert.ok(byText.some(r => r.kind === 'task' && r.title === '提交周报'));
  const byTag = searchAll('文档', state, opts);
  assert.ok(byTag.some(r => r.kind === 'task' && r.title === '提交周报'));
  assert.equal(searchAll('Q4', state, opts).length > 0, true);
  assert.equal(searchAll('q4', state, opts).length > 0, true);
});

test('searches note body, not just the title', () => {
  const hits = searchAll('灰度', state, opts);
  const note = hits.find(r => r.kind === 'note');
  assert.ok(note, 'body match must surface the note');
  assert.equal(note.title, '周会要点');
  assert.match(note.meta, /灰度/);
});

test('ledger results carry the signed amount and date', () => {
  const [expense] = searchAll('打印周报', state, opts).filter(r => r.kind === 'ledger');
  assert.equal(expense.meta, '-¥45.50 · 2026-10-15');
  const [income] = searchAll('项目奖金', state, opts).filter(r => r.kind === 'ledger');
  assert.equal(income.meta, '+¥1200.00 · 2026-10-02');
});

test('reminders, links and sport records are searchable', () => {
  assert.ok(searchAll('喝水', state, opts).some(r => r.kind === 'reminder'));
  assert.ok(searchAll('example.com', state, opts).some(r => r.kind === 'link'));
  assert.ok(searchAll('run', state, opts).some(r => r.kind === 'sport'));
});

test('sport records match both the visible label and stored type without duplicating hits', () => {
  const byLabel = searchAll('跑步', state);
  assert.equal(byLabel.length, 1);
  assert.equal(byLabel[0].title, '跑步 32 分钟');
  assert.deepEqual(searchAll('RUN', state), byLabel);
  assert.equal(searchAll('骑行', { sport: [{ id: 7, type: 'bike', minutes: 5 }] })[0].entityId, 7);
});

test('palette keys stay namespaced but navigation gets the original typed ID for every result', () => {
  const records = { ...state, reminders: [{ id: 'r-31', label: '喝水' }] };
  for (const [query, kind, id, page] of [
    ['提交周报', 'task', 1, 'todo'], ['打印周报', 'ledger', 21, 'ledger'],
    ['喝水', 'reminder', 'r-31', 'calendar'], ['example.com', 'link', 41, 'bookmarks'],
    ['run', 'sport', 51, 'sport']
  ]) {
    const [hit] = searchAll(query, records);
    assert.deepEqual([hit.id, hit.kind, hit.entityId, hit.page], [`${kind}-${id}`, kind, id, page]);
  }
});

test('results are grouped with tasks first and carry a destination page', () => {
  const hits = searchAll('周', state, opts);
  const kinds = hits.map(r => r.kind);
  const firstTask = kinds.indexOf('task');
  const firstOther = kinds.findIndex(k => k !== 'task');
  if (firstTask >= 0 && firstOther >= 0) assert.ok(firstTask < firstOther);
  for (const hit of hits) assert.ok(hit.page, `${hit.kind} must name a page`);
});

test('per-kind results are capped so the palette stays readable', () => {
  const many = {
    ...state,
    todos: Array.from({ length: 40 }, (_, i) => ({
      id: 100 + i, text: `任务 ${i}`, done: false, date: '', time: '', tag: ''
    }))
  };
  const hits = searchAll('任务', many, opts).filter(r => r.kind === 'task');
  assert.equal(hits.length, 5);
});

test('today dates render as 今天, other dates as month-day', () => {
  const today = searchAll('提交周报', state, opts).find(r => r.kind === 'task');
  assert.match(today.meta, /今天/);
  const past = searchAll('Q4', state, opts).find(r => r.kind === 'task');
  assert.match(past.meta, /10-17/);
});

test('long bodies are clipped rather than dumped into the palette', () => {
  const long = { ...state, notes: [{ id: 99, title: '长文', body: '关键词' + 'x'.repeat(500) }] };
  const [hit] = searchAll('关键词', long, opts);
  assert.ok([...hit.meta].length <= 61, 'snippet must stay bounded');
});

test('every kind has a display label', () => {
  for (const kind of ['task', 'note', 'project', 'ledger', 'reminder', 'link', 'sport']) {
    assert.ok(KIND_LABELS[kind], `${kind} needs a label`);
  }
});

test('projects are searchable and note/project hits carry entityId', () => {
  const withProjects = {
    ...state,
    projects: [
      {
        id: 'proj-1',
        name: '小程序重构上线',
        meta: 'Q4 交付',
        target: '完成全端灰度发布',
        milestones: [{ id: 'm1', text: '性能压测通过', done: false }]
      }
    ]
  };
  const noteHit = searchAll('灰度', withProjects, opts).find(r => r.kind === 'note');
  assert.equal(noteHit?.entityId, 11);

  const projHitByName = searchAll('小程序', withProjects, opts).find(r => r.kind === 'project');
  assert.equal(projHitByName?.page, 'projects');
  assert.equal(projHitByName?.entityId, 'proj-1');

  const projHitByMs = searchAll('压测', withProjects, opts).find(r => r.kind === 'project');
  assert.equal(projHitByMs?.entityId, 'proj-1');
});

// Run the actual setup, lifecycle and computed filters. The virtual list boundary
// records the ID at the requested index, not just the index or the search text.
const jsUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const renderer = createRenderer({ createComment: () => ({}), insert() {}, remove() {} });
const settled = () => new Promise(setImmediate);
async function mountView(t, name, records, target, { filter = 'today', prefill } = {}) {
  const url = new URL(`../src/views/${name}View.vue`, import.meta.url);
  const { descriptor } = parse(await readFile(url, 'utf8'), { filename: url.pathname });
  const { content } = compileScript(descriptor, { id: name });
  const source = content.replace(/from ['"]([^'"]+)['"]/g, (_, spec) => {
    const resolved = spec === 'vue' ? import.meta.resolve('vue')
      : spec.endsWith('useWorkbench.js') ? jsUrl('export const useWorkbench = () => window.wb; export const SPORTS = [];')
      : spec.endsWith('assets.js') ? jsUrl('export const asset = String;')
      : spec.endsWith('.vue') ? jsUrl('export default {};') : new URL(spec, url).href;
    return `from '${resolved}'`;
  });
  const { default: component } = await import(jsUrl(`${source}\n//# sourceURL=${url.href}`));
  const wb = {
    state: reactive(records), todayStr: ref(opts.today), nowDate: ref(new Date()), todoFilter: ref(filter), replacementRevision: ref(0),
    navigationRevision: ref(0), currentRole: ref({}), projectsList: ref(records.projects), prefillState: reactive({ kind: '' }),
    consumePrefill(slot) {
      const payload = this.prefillState[slot];
      this.prefillState[slot] = null;
      if (this.prefillState.kind === slot) this.prefillState.kind = '';
      return payload;
    },
    focusEntity: ref(target), consumeFocusEntity(hit) { if (hit === this.focusEntity.value) this.focusEntity.value = null; }
  };
  const old = globalThis.window;
  globalThis.window = Object.assign(new EventTarget(), { wb, innerHeight: 800 });
  function deliver(slot, payload) {
    wb.navigationRevision.value++;
    wb.prefillState[slot] = { ...payload, ts: Date.now() };
    wb.prefillState.kind = slot;
  }
  if (prefill) deliver(...prefill);
  const focused = [];
  const row = (id, index) => ({
    dataset: { entityId: String(id) }, scrollIntoView() {}, focus() { focused.push([index, id]); }
  });
  let view;
  const app = renderer.createApp({ setup() {
    view = component.setup({}, { emit() {}, expose() {} });
    const list = view.virtualListRef || view.listRef;
    if (list) list.value = {
      scrollToIndex(index) { return row((view.rows || view.filtered).value[index].id, index); },
      querySelectorAll() { return [row('leaving'), row(view.highlightedId.value)]; }
    };
    for (const key of ['quickInput', 'minutesField', 'waterField', 'stepsField', 'scheduleField']) {
      if (view[key]) view[key].value = row(key);
    }
    return () => null;
  } });
  t.after(() => { app.unmount(); if (old === undefined) delete globalThis.window; else globalThis.window = old; });
  app.mount({});
  await settled();
  return { wb, view, focused, deliver };
}

test('task hits reveal hidden rows on mount and in matrix mode, even beyond the virtual window', async t => {
  const todos = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, done: false, date: opts.today }));
  todos.push({ id: 121, done: true, date: '' });
  const { wb, view, focused } = await mountView(t, 'Todo', { todos }, { kind: 'task', id: 121, ts: Date.now() });
  assert.deepEqual(focused, [[120, 121]]);
  assert.equal(wb.focusEntity.value, null);
  assert.equal(wb.todoFilter.value, 'today', 'an entity reveal must not change the next visit');
  view.viewMode.value = 'matrix';
  view.selectFilter('today');
  wb.focusEntity.value = { kind: 'task', id: 1, ts: Date.now() };
  await settled();
  assert.equal(view.viewMode.value, 'list');
  assert.equal(wb.todoFilter.value, 'today');
  assert.equal(view.focusedTaskId.value, 1);
  assert.deepEqual(focused.at(-1), [119, 1]);
  assert.equal(wb.focusEntity.value, null);
});

test('temporary task reveal leaves Upcoming intact, manual tabs still persist', async t => {
  const todos = [...state.todos, { id: 4, done: false, date: '2027-01-01' }];
  const { wb, view } = await mountView(t, 'Todo', { todos }, { kind: 'task', id: 2 }, { filter: 'upcoming' });
  assert.equal(wb.todoFilter.value, 'upcoming');
  assert.equal(view.rows.value.length, todos.length);
  view.selectFilter('upcoming');
  assert.deepEqual(view.rows.value.map(item => item.id), [4]);
  view.selectFilter('anytime');
  assert.equal(wb.todoFilter.value, 'anytime');
  assert.deepEqual(view.rows.value.map(item => item.id), [3]);
});

test('same-page navigation ends a temporary task reveal without persisting the temporary tab', async t => {
  const { wb, view } = await mountView(t, 'Todo', state, { kind: 'task', id: 3 });
  assert.equal(view.activeFilter.value, 'all');
  assert.equal(view.focusedTaskId.value, 3);
  wb.navigationRevision.value++;
  wb.focusEntity.value = { kind: '', id: null };
  await settled();
  assert.equal(view.activeFilter.value, 'today');
  assert.equal(view.focusedTaskId.value, null);
  assert.deepEqual(view.rows.value.map(task => task.id), [1]);
});

test('todo shortcuts prefill on mount and again on the same page, without creating a task', async t => {
  const { view, wb, deliver, focused } = await mountView(t, 'Todo', { todos: [] }, null, {
    prefill: ['todo', resolveLocalShortcut('开会').payload]
  });
  assert.equal(view.quickText.value, '开会');
  for (const text of ['发邮件', '写周报']) {
    deliver('todo', resolveLocalShortcut(text).payload);
    await settled();
    assert.equal(view.quickText.value, text);
    assert.equal(wb.prefillState.todo, null);
  }
  assert.deepEqual(focused.map(([, id]) => id), ['quickInput', 'quickInput', 'quickInput']);
  assert.equal(wb.state.todos.length, 0);
});

test('sport shortcuts focus the missing duration and do not carry a previous suggested distance', async t => {
  const { view, wb, deliver, focused } = await mountView(t, 'Sport', { sport: [] });
  deliver('sport', resolveLocalShortcut('骑行5公里').payload);
  await settled();
  assert.deepEqual({ ...view.form }, { type: 'bike', minutes: '', distance: '5' });
  deliver('sport', resolveLocalShortcut('游泳').payload);
  await settled();
  assert.deepEqual({ ...view.form }, { type: 'swim', minutes: '', distance: '' });
  assert.equal(wb.prefillState.sport, null);
  assert.deepEqual(focused.map(([, id]) => id), ['minutesField', 'minutesField']);
  assert.equal(wb.state.sport.length, 0);
});

test('water and steps shortcuts focus their own editable field, including zero steps, without recording', async t => {
  const { view, wb, deliver, focused } = await mountView(t, 'Habits', { water: {}, steps: {} });
  deliver('water', resolveLocalShortcut('喝水').payload);
  await settled();
  assert.equal(view.customWater.value, '250');
  view.customWater.value = '350';
  deliver('steps', { field: 'steps', steps: 0 });
  await settled();
  assert.equal(view.stepInput.value, '0');
  assert.equal(view.customWater.value, '350');
  assert.equal(wb.prefillState.kind, '');
  assert.deepEqual(focused.map(([, id]) => id), ['waterField', 'stepsField']);
  assert.deepEqual(wb.state, { water: {}, steps: {} });
  let prevented = 0;
  for (const repeat of [true, false]) {
    view.preventRepeatedSubmit({ repeat, preventDefault() { prevented++; } });
    assert.equal(prevented, 1);
  }
});

test('calendar consumes a reminder shortcut in place without resetting the schedule or saving', async t => {
  const { view, wb, deliver, focused } = await mountView(t, 'Calendar', { reminders: [] });
  view.schedule.time = '19:15';
  deliver('reminder', { label: '复盘' });
  await settled();
  assert.equal(view.schedule.label, '复盘');
  assert.equal(view.schedule.time, '19:15');
  assert.equal(focused.at(-1)[1], 'scheduleField');
  assert.equal(wb.prefillState.reminder, null);
  assert.equal(wb.state.reminders.length, 0);
});

test('ledger navigates to an old month, dropping only incompatible filters and preserving the draft', async t => {
  const ledger = [...state.ledger, { ...state.ledger[0], id: 23, date: '2025-01-12' }];
  const { wb, view, focused } = await mountView(t, 'Ledger', { ledger });
  view.form.note = '未保存';
  view.catFilter.value = ledger[0].cat;
  view.searchQuery.value = '不匹配';
  wb.focusEntity.value = { kind: 'ledger', id: 23, ts: Date.now() };
  await settled();
  assert.equal(view.catFilter.value, ledger[0].cat);
  assert.equal(view.filter.value, 'all');
  assert.equal(view.searchQuery.value, '');
  assert.deepEqual(focused, [[1, 23]]);
  assert.equal(wb.focusEntity.value, null);
  assert.equal(view.form.note, '未保存');
  wb.focusEntity.value = { kind: 'ledger', id: 22, ts: Date.now() };
  await settled();
  assert.equal(view.catFilter.value, null);
  assert.deepEqual(focused.at(-1), [1, 22]);
});

test('bookmark navigation uses record metadata for shared URLs and keeps matching filters', async t => {
  const links = [state.links[0], { ...state.links[0], id: 42 }];
  const { wb, view, focused } = await mountView(t, 'Bookmarks', { links });
  wb.getLinkMeta = (_, id) => ({ category: id === 41 ? '研发' : '设计', pinned: id === 42 });
  view.activeCategory.value = '设计';
  view.searchQuery.value = 'example.COM';
  view.pinnedOnly.value = true;
  wb.focusEntity.value = { kind: 'link', id: 42 };
  await settled();
  assert.equal(view.activeCategory.value, '设计');
  assert.equal(view.pinnedOnly.value, true);
  wb.focusEntity.value = { kind: 'link', id: 41 };
  await settled();
  assert.equal(view.activeCategory.value, '全部');
  assert.equal(view.pinnedOnly.value, false);
  assert.equal(view.searchQuery.value, 'example.COM');
  assert.equal(view.editorOpen.value, false);
  assert.deepEqual(focused.map(([, id]) => id), [42, 41]);
});

test('sport navigation exposes one older hit without expanding all history, ignores deleted targets', async t => {
  const sport = Array.from({ length: 500 }, (_, id) => ({ id, date: opts.today }));
  const { wb, view, focused } = await mountView(t, 'Sport', { sport }, { kind: 'sport', id: 1 });
  assert.equal(view.visibleRecords.value.length, 31);
  assert.equal(view.visibleRecords.value.at(-1).id, 1);
  wb.navigationRevision.value++;
  wb.focusEntity.value = { kind: '', id: null };
  await settled();
  assert.equal(view.visibleRecords.value.length, 30);
  assert.equal(view.highlightedId.value, null);
  wb.navigationRevision.value++;
  wb.focusEntity.value = { kind: 'sport', id: 499 };
  await settled();
  assert.equal(view.visibleRecords.value.length, 30);
  wb.focusEntity.value = { kind: 'sport', id: 999 };
  await settled();
  assert.equal(wb.focusEntity.value, null);
  assert.deepEqual(focused.map(([, id]) => id), [1, 499]);
});

test('project navigation keeps a matching view, reveals a hidden client, and never opens editing', async t => {
  const projects = [{ id: 'p-a', mode: 'course' }, { id: 'p-b', mode: 'client' }];
  const { wb, view, focused } = await mountView(t, 'Projects', { projects });
  view.activeMode.value = 'course';
  wb.focusEntity.value = { kind: 'project', id: 'p-a' };
  await settled();
  assert.equal(view.activeMode.value, 'course');
  wb.focusEntity.value = { kind: 'project', id: 'p-b' };
  await settled();
  assert.equal(view.activeMode.value, 'all');
  assert.equal(view.editingProjectId.value, null);
  assert.deepEqual(focused.map(([, id]) => id), ['p-a', 'p-b']);
});

test('opening a paused one-off reminder selects its calendar date without changing the reminder', async t => {
  const record = { id: 'r-a', kind: 'once', date: '2025-06-18', enabled: false };
  const { wb, view, focused } = await mountView(t, 'Calendar', { reminders: [record] }, { kind: 'reminder', id: record.id });
  assert.equal(view.monthLabel.value, '2025年6月');
  assert.equal(view.selectedDate.value, record.date);
  assert.equal(record.enabled, false);
  assert.equal(focused.at(-1)[1], record.id);
  assert.equal(wb.focusEntity.value, null);
});
