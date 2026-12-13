import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRenderer, nextTick, reactive, ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import {
  AGENT_STORAGE_KEY, AGENT_SESSION_KEY, DEFAULT_AGENT, loadAgentConfig, saveAgentConfig,
  loadAgentSession, saveAgentSession, resetAgentConfig
} from '../js/agent.js';

// Exercise the real <script setup> and Vue watchers/lifecycle without a browser or Vite.
// Only stub the app shell and template-only assets; all AI modules run unmodified.
const jsUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
async function component(path) {
  const url = new URL(`../src/${path}.vue`, import.meta.url);
  const { descriptor } = parse(await readFile(url, 'utf8'), { filename: path });
  const { content } = compileScript(descriptor, { id: path });
  const source = content.replace(/from ['"]([^'"]+)['"]/g, (_, specifier) => {
    const target = specifier.endsWith('useWorkbench.js') ? jsUrl(`export * from '${new URL(specifier, url).href}'; export const useWorkbench = () => window.wb;`)
      : specifier.endsWith('assets.js') ? jsUrl('export const asset = String;')
      : specifier.endsWith('.vue') ? jsUrl('export default {};')
      : specifier === 'vue' ? import.meta.resolve('vue') : new URL(specifier, url).href;
    return `from '${target}'`;
  });
  return (await import(jsUrl(`${source}\n//# sourceURL=${url.href}`))).default;
}
const [Palette, Settings, Task, Home, Standup, Todo] = await Promise.all([
  'components/CommandPalette', 'views/SettingsView', 'components/TaskDialog', 'views/HomeView', 'views/StandupView', 'views/TodoView'
].map(component));
const renderer = createRenderer({ createComment: () => ({}), insert() {}, remove() {} });
const config = { ...DEFAULT_AGENT, provider: 'openai', apiKey: 'fake-test-key', model: 'chosen' };
const chat = (content = '旧回复\nACTIONS: [{"kind":"water","ml":250}]') => ({
  choices: [{ message: { content } }]
});
const models = { data: [{ id: 'available' }] };

function fixture(t, initial = config) {
  const calls = [], actions = [], messages = [], apps = new Set();
  const wb = {
    projectsList: ref([]), storageReadOnly: ref(false), storageBlocked: ref(false),
    state: reactive({ settings: {}, todos: [], notes: [], study: {} }),
    extState: reactive({ subtasks: {}, recurrence: {}, monthlyAnchors: {} }), todoFilter: ref('all'),
    getSubtasks: id => wb.extState.subtasks[id] || [],
    getTaskRecurrence: id => wb.extState.recurrence[id] || 'none',
    setSubtasks(id, steps) { actions.push({ id, steps }); return true; },
    updateTodo(id, patch) { actions.push({ id, patch }); return true; },
    deleteTodo(id) { actions.push({ id }); return true; },
    standupDraft: reactive({ highlights: '', blockers: '' }), prefillState: reactive({ kind: '' }),
    todayStr: ref('2026-10-12'), nowDate: ref(new Date(2026, 9, 12)), replacementRevision: ref(0),
    openTodayTasks: ref([]), studyTodayMinutes: ref(0), breakMinutes: ref(5), consumePrefill() {},
    execIntent(action) { actions.push(action); return true; }, showToast(text) { messages.push(text); },
    askConfirm({ onConfirm }) { wb.confirm = onConfirm; }
  };
  function storage() {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
  }
  t.after(() => { for (const app of apps) app.unmount(); });
  for (const [key, value] of Object.entries({
    window: Object.assign(new EventTarget(), { wb, confirm: () => true }),
    localStorage: storage(), sessionStorage: storage()
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  localStorage.setItem(AGENT_STORAGE_KEY, JSON.stringify(initial));
  // Ignore abort, so stale responses can still arrive even after cancellation.
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const { promise, resolve } = Promise.withResolvers();
    calls.push({ url, options, respond: data => resolve({ ok: true, json: async () => data }) });
    return promise;
  });
  function mount(view, task = null) {
    const props = reactive({ open: false, task });
    let state;
    const app = renderer.createApp({
      setup() {
        state = view.setup(props, { expose() {}, emit(_, open) { props.open = open; } });
        return () => null;
      }
    });
    app.mount({});
    apps.add(app);
    props.open = true;
    return { ...state, props, unmount() { apps.delete(app); app.unmount(); } };
  }
  return { calls, actions, messages, wb, mount };
}

test('explicit none stays offline with a saved key, URL edits, model chips and manual probes', async t => {
  const { mount, calls, wb } = fixture(t);
  const s = mount(Settings);
  s.agent.provider = 'none';
  s.agent.baseUrl = 'https://other.test/v1';
  await nextTick();
  s.selectModelChip('new-model');
  const save = s.saveAgent();
  calls.at(-1)?.respond(models);
  await save;
  const probe = s.loadAgentModels();
  calls.at(-1)?.respond(models);
  await probe;
  s.testAgent();
  assert.equal(s.agent.provider, 'none');
  assert.equal(loadAgentConfig().provider, 'none');
  assert.equal(loadAgentConfig().apiKey, config.apiKey);
  assert.equal(wb.confirm, undefined);
  assert.equal(calls.length, 0);
});

test('autoModels respects opt-out, keeps explicit models and selects a default only when blank', async t => {
  const { mount, calls } = fixture(t);
  const s = mount(Settings);
  s.agent.autoModels = false;
  await s.saveAgent();
  assert.equal(calls.length, 0);
  s.agent.autoModels = true;
  for (const model of ['chosen', '']) {
    s.agent.model = model;
    const save = s.saveAgent();
    assert.equal(calls.at(-1).url, 'https://api.openai.com/v1/models');
    calls.at(-1).respond(models);
    await save;
    assert.equal(loadAgentConfig().model, model || 'available');
    assert.deepEqual(s.discoveredModels.value, ['available']);
  }
  assert.equal(calls.length, 2);
});

test('stale probes cannot restore cleared settings, write to another key or clear newer busy state', async t => {
  const { mount, calls, wb } = fixture(t);
  const s = mount(Settings);
  s.agent.model = '';
  const first = s.saveAgent();
  s.agent.apiKey = 'new-test-key';
  const second = s.saveAgent();
  calls[0].respond(models);
  await first;
  assert.equal(s.agent.model, '');
  assert.equal(s.agentModelsBusy.value, true);
  s.clearAllAgent();
  wb.confirm();
  calls[1].respond(models);
  await second;
  assert.deepEqual(s.discoveredModels.value, []);
  assert.equal(localStorage.getItem(AGENT_STORAGE_KEY), null);
  Object.assign(s.agent, config);
  s.testAgent();
  const check = wb.confirm();
  s.agent.provider = 'none';
  calls.at(-1).respond(chat('ok'));
  await check;
  assert.equal(s.agent.provider, 'none');
  assert.equal(localStorage.getItem(AGENT_STORAGE_KEY), null);
});

test('a connection confirmation is invalid after key removal or unmount', async t => {
  const { mount, calls, wb } = fixture(t);
  const s = mount(Settings);
  s.testAgent();
  s.clearAgentKey();
  const first = wb.confirm();
  calls.at(-1)?.respond(chat('ok'));
  await first;
  Object.assign(s.agent, config);
  s.testAgent();
  s.unmount();
  const second = wb.confirm();
  calls.at(-1)?.respond(chat('ok'));
  await second;
  assert.equal(calls.length, 0);
});

test('late palette actions never execute behind /help, including Enter in the same tick', async t => {
  const { mount, calls, actions } = fixture(t);
  const p = mount(Palette);
  await nextTick();
  p.input.value = '帮我总结今天';
  await nextTick();
  const pending = p.sendAI();
  p.input.value = '/help';
  calls[0].respond(chat());
  await pending;
  p.onKeydown({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(actions, []);
  assert.equal(p.intents.value.length, 0);
  assert.equal(loadAgentSession(), null);
  p.input.value = '午餐32元';
  await nextTick();
  p.input.value = '/help';
  p.onKeydown({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(actions, []);
});

test('composition keys never execute an action or submit an incomplete subtask', async t => {
  const { mount, actions } = fixture(t);
  const p = mount(Palette), dialog = mount(Task);
  await nextTick();
  p.input.value = '午餐 32 元';
  dialog.newSubtaskText.value = '草稿';
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    p.onKeydown({ key: 'Enter', ...composition });
    dialog.onSubtaskEnter(composition);
  }
  assert.deepEqual(actions, []);
  assert.deepEqual(dialog.form.subtasks, []);
  p.onKeydown({ key: 'Enter', preventDefault() {} });
  dialog.onSubtaskEnter({ preventDefault() {} });
  assert.equal(actions[0].kind, 'ledger');
  assert.equal(dialog.form.subtasks[0].text, '草稿');
});

test('close, reopen, new prompt and reset discard old replies without unlocking a newer request', async t => {
  const { mount, calls } = fixture(t);
  const p = mount(Palette);
  await nextTick();
  for (const change of [() => p.close(), () => p.resetSession(), () => { p.input.value = '新问题'; }]) {
    p.input.value = '帮我总结今天';
    await nextTick();
    const pending = p.sendAI();
    change();
    await nextTick();
    p.props.open = true;
    await nextTick();
    calls.at(-1).respond(chat());
    await pending;
    assert.equal(p.reply.value, '');
    assert.equal(p.sessionCount.value, 0);
    assert.equal(loadAgentSession(), null);
  }
  const first = p.sendAI();
  p.input.value = '帮我总结本周';
  await nextTick();
  const second = p.sendAI();
  calls.at(-2).respond(chat());
  await first;
  assert.equal(p.sending.value, true);
  calls.at(-1).respond(chat('新回复'));
  await second;
  assert.equal(p.reply.value, '新回复');
  assert.equal(p.sessionCount.value, 1);
});

test('service changes and reset clear stored and in-memory history and invalidate pending previews', async t => {
  const { mount, calls } = fixture(t);
  saveAgentSession({ id: 'session1', messages: [{ role: 'user', content: 'previous chat' }] });
  const p = mount(Palette);
  await nextTick();
  assert.equal(p.sessionCount.value, 1);
  saveAgentConfig({ ...config, autoModels: false });
  assert.equal(p.sessionCount.value, 1);
  for (const change of [{ provider: 'deepseek' }, { baseUrl: 'https://second.test/v1' }, { apiKey: 'different-test-key' }]) {
    saveAgentConfig({ ...loadAgentConfig(), ...change });
    assert.equal(p.sessionCount.value, 0);
    assert.equal(sessionStorage.getItem(AGENT_SESSION_KEY), null);
    assert.deepEqual(p.intents.value, []);
    p.input.value = '帮我总结今天';
    await nextTick();
    const request = p.sendAI();
    assert.equal(JSON.parse(calls.at(-1).options.body).messages.length, 2);
    calls.at(-1).respond(chat());
    await request;
    assert.equal(p.sessionCount.value, 1);
    assert.equal(p.intents.value.length, 1);
  }
  p.input.value = '帮我总结本周';
  await nextTick();
  const pending = p.sendAI();
  resetAgentConfig();
  calls.at(-1).respond(chat());
  await pending;
  assert.equal(p.sessionCount.value, 0);
  assert.equal(loadAgentSession(), null);
  assert.equal(p.canSendAI.value, false);
});

test('another tab changing provider cannot redirect pending work, even before the storage event', async t => {
  const { mount, calls } = fixture(t);
  const p = mount(Palette);
  await nextTick();
  p.input.value = '帮我总结今天';
  const first = p.sendAI();
  localStorage.setItem(AGENT_STORAGE_KEY, JSON.stringify({ ...config, provider: 'deepseek' }));
  calls[0].respond(chat());
  await first;
  assert.equal(loadAgentSession(), null);
  assert.deepEqual(p.intents.value, []);
  assert.equal(p.endpointOrigin.value, 'https://api.deepseek.com');
  p.input.value = '帮我总结今天';
  const second = p.sendAI();
  calls[1].respond(chat());
  await second;
  const oldValue = localStorage.getItem(AGENT_STORAGE_KEY);
  localStorage.removeItem(AGENT_STORAGE_KEY);
  window.dispatchEvent(Object.assign(new Event('storage'), { key: AGENT_STORAGE_KEY, oldValue, newValue: null }));
  assert.equal(p.sessionCount.value, 0);
  assert.deepEqual(p.intents.value, []);
  assert.equal(loadAgentSession(), null);
});

test('a same-tab refresh restores only the original recipient’s history after endpoint or key changes', t => {
  fixture(t);
  const prior = { id: 'old-chat', messages: [{ role: 'user', content: 'old prompt' }] };
  saveAgentSession(prior);
  assert.deepEqual(loadAgentSession(), prior);
  const cached = sessionStorage.getItem(AGENT_SESSION_KEY);
  assert.doesNotMatch(cached, /fake-test-key/);
  localStorage.setItem(AGENT_STORAGE_KEY, JSON.stringify({ ...config, baseUrl: 'https://new.test/v1' }));
  assert.equal(loadAgentSession(), null);
  assert.equal(sessionStorage.getItem(AGENT_SESSION_KEY), null);
  saveAgentConfig({ ...config, apiKey: 'rotated-test-key' });
  sessionStorage.setItem(AGENT_SESSION_KEY, cached); // the original tab wasn't listening while unloaded
  assert.equal(loadAgentSession(), null);
  saveAgentSession(prior);
  saveAgentConfig({ ...loadAgentConfig(), autoModels: false });
  assert.deepEqual(loadAgentSession(), prior);
});

test('a stale TaskDialog cannot overwrite changes from another tab or a replacement', async t => {
  const { mount, wb, actions, messages } = fixture(t);
  const { subtasks, recurrence } = wb.extState;
  const original = { id: 1, text: '原任务', tag: '计划' };
  for (const change of [
    () => { subtasks[1] = [{ id: 'b', text: '新步骤' }]; },
    () => { recurrence[1] = 'weekly'; },
    () => { wb.state.todos = [{ ...original, text: '新标题' }]; },
    () => { wb.state.todos = []; },
    () => { wb.replacementRevision.value++; }
  ]) {
    wb.state.todos = [{ ...original }];
    delete subtasks[1];
    delete recurrence[1];
    const dialog = mount(Task, wb.state.todos[0]);
    await nextTick();
    dialog.form.text = '本地草稿';
    change();
    dialog.submit();
    dialog.remove();
    assert.deepEqual(actions, []);
    assert.equal(wb.confirm, undefined);
    assert.match(messages.at(-1), /重新打开/);
    assert.equal(dialog.form.text, '本地草稿');
    dialog.unmount();
  }
});

test('TaskDialog blocks submit/delete during AI, permits unrelated changes, rechecks delete confirmation', async t => {
  const { mount, wb, actions, calls } = fixture(t);
  wb.state.todos = [{ id: 1, text: '原任务' }];
  const dialog = mount(Task, wb.state.todos[0]);
  await nextTick();
  const pending = dialog.requestAiBreakdown();
  dialog.submit();
  dialog.remove();
  calls[0].respond(chat('{"steps":["甲","乙"]}'));
  await pending;
  assert.deepEqual(actions, []);
  assert.equal(wb.confirm, undefined);
  wb.state.todos = [{ text: '原任务', id: 1 }, { id: 2, text: '无关任务' }];
  dialog.submit();
  assert.equal(actions[0].patch.subtasks.length, 2);
  const deleting = mount(Task, wb.state.todos[0]);
  await nextTick();
  deleting.remove();
  wb.extState.recurrence[1] = 'monthly';
  wb.confirm();
  assert.equal(actions.length, 1);
});

test('TodoView inline AI discards edits, replacement and unmount; keeps concurrent checklist additions', async t => {
  const { mount, wb, actions, calls } = fixture(t);
  const todo = mount(Todo);
  wb.state.todos = [{ id: 1, text: '原任务', tag: '计划' }];
  const steps = chat('{"steps":["甲","乙"]}');
  for (const change of [
    () => { wb.state.todos[0].text = '已修改'; },
    () => { wb.state.todos = [{ ...wb.state.todos[0] }]; },
    () => { wb.replacementRevision.value++; }
  ]) {
    const pending = todo.runInlineAiBreakdown(wb.state.todos[0]);
    change();
    calls.at(-1).respond(steps);
    await pending;
    assert.deepEqual(actions, []);
  }
  const current = todo.runInlineAiBreakdown(wb.state.todos[0]);
  wb.extState.subtasks[1] = [{ id: 'b', text: '甲', done: true }];
  calls.at(-1).respond(steps);
  await current;
  assert.deepEqual(actions[0].steps, [{ id: 'b', text: '甲', done: true }, { text: '乙', done: false }]);
  const late = todo.runInlineAiBreakdown(wb.state.todos[0]);
  todo.unmount();
  calls.at(-1).respond(steps);
  await late;
  assert.equal(actions.length, 1);
});

test('TaskDialog ignores results after a title edit, close/reopen with the same title or replacement', async t => {
  const { mount, calls, messages, wb } = fixture(t);
  const dialog = mount(Task);
  await nextTick();
  const steps = chat('{"steps":["甲","乙"]}');
  for (const change of [() => { dialog.form.text = '已修改'; }, () => dialog.close(), () => wb.replacementRevision.value++]) {
    dialog.form.text = '汇报';
    const request = dialog.requestAiBreakdown();
    change();
    await nextTick();
    dialog.props.open = true;
    await nextTick();
    dialog.form.text = '汇报';
    calls.at(-1).respond(steps);
    await request;
    assert.deepEqual(dialog.form.subtasks, []);
    assert.deepEqual(messages, []);
  }
  const current = dialog.requestAiBreakdown();
  calls.at(-1).respond(steps);
  await current;
  assert.deepEqual(dialog.form.subtasks.map(s => s.text), ['甲', '乙']);
});

test('Standup counts the calendar week, not the preceding seven days or just the preview rows', async t => {
  const { mount, wb, messages, calls } = fixture(t, { ...config, provider: 'none' });
  wb.studySecondsOn = day => day === wb.todayStr.value ? 119 : wb.state.study[day] || 0;
  wb.studyTodayMinutes.value = 1;
  wb.state.study = { '2026-10-11': 3600, '2026-10-12': 90 };
  wb.state.todos = Array.from({ length: 18 }, (_, id) => ({ id, text: `任务${id}`, done: true,
    completedAt: new Date(2026, 9, 12, 6, id).getTime() }));
  wb.state.todos.push({ id: 19, done: true, completedAt: new Date(2026, 9, 13).getTime() });
  wb.openTodayTasks.value = Array.from({ length: 13 }, (_, id) => ({ id, text: `待办${id}` }));
  const report = mount(Standup);
  report.range.value = 'week';
  assert.equal(report.focus.value, 1);
  assert.match(report.markdownSummary.value, /已完成\*\*：18 项/);
  assert.match(report.plainSummary.value, /进行中 13 项/);
  assert.equal(report.done.value.length, 16);
  assert.equal(report.doing.value.length, 12);
  wb.nowDate.value = new Date(2026, 9, 13);
  wb.todayStr.value = '2026-10-13';
  assert.equal(report.focus.value, 3);
  wb.copyText = async () => false;
  await report.copyReport();
  await report.copyArchived({ markdown: 'test' });
  assert.equal(report.copied.value, false);
  assert.deepEqual(messages, []);
  await report.runAiPolish('concise');
  assert.match(report.aiPolishedPreview.value.highlights, /已完成（19 项）/);
  assert.match(report.aiPolishedPreview.value.highlights, /推进中（13 项）/);
  assert.equal(calls.length, 0);
});

test('Home and Standup discard stale pending and visible previews on edit, reset and unmount', async t => {
  const { mount, calls, wb, messages } = fixture(t);
  const home = mount(Home), report = mount(Standup);
  home.quickText.value = '帮我总结今天';
  const first = home.triggerAiOmnibox();
  const second = report.runAiPolish();
  home.quickText.value = '/help';
  wb.standupDraft.highlights = '改过的草稿';
  calls[0].respond(chat());
  calls[1].respond(chat('{"highlights":"旧建议"}'));
  await Promise.all([first, second]);
  assert.equal(home.aiParsedResult.value, null);
  assert.equal(report.aiPolishedPreview.value, null);
  assert.deepEqual(messages, []);
  home.quickText.value = '帮我总结今天';
  const third = home.triggerAiOmnibox();
  calls.at(-1).respond(chat());
  await third;
  assert.equal(home.aiParsedResult.value.actions.length, 1);
  const fourth = report.runAiPolish();
  report.unmount();
  resetAgentConfig();
  calls.at(-1).respond(chat('{"highlights":"旧建议"}'));
  await fourth;
  assert.equal(home.aiParsedResult.value, null);
  assert.equal(report.aiPolishedPreview.value, null);
  assert.deepEqual(messages, []);
});

test('local mode still generates usable Home, Task and Standup results without fetch', async t => {
  const { mount, calls, wb } = fixture(t, { ...config, provider: 'none' });
  const home = mount(Home), dialog = mount(Task), report = mount(Standup);
  await nextTick();
  home.quickText.value = '午餐 32 元';
  dialog.form.text = '写周报';
  wb.standupDraft.highlights = '原草稿';
  await Promise.all([home.triggerAiOmnibox(), dialog.requestAiBreakdown(), report.runAiPolish()]);
  assert.equal(home.aiParsedResult.value.mode, 'local');
  assert.ok(dialog.form.subtasks.length > 0);
  const preview = report.aiPolishedPreview.value;
  assert.equal(preview.mode, 'local');
  report.applyAiPolish();
  assert.equal(wb.standupDraft.highlights, preview.highlights);
  assert.equal(wb.standupDraft.blockers, preview.blockers);
  report.undoAiPolish();
  assert.equal(wb.standupDraft.highlights, '原草稿');
  assert.equal(calls.length, 0);
});
