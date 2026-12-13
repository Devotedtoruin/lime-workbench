import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextTick } from 'vue';
import { defaultState, parseBackup } from '../js/state.js';
import { STORAGE_KEY } from '../js/storage.js';
import { EXT_STORAGE_KEY } from '../js/extension-store.js';
import { APPEARANCE_STORAGE_KEY } from '../js/appearance.js';
import { AGENT_STORAGE_KEY } from '../js/agent.js';
import { makeTimer } from '../js/reminders.js';

// Exercise the real Vue singleton, persistence boundaries and handlers, not a parallel model.
let instance = 0;
async function fixture(t, { main, ext, start = '2027-01-31T12:00:00', denied = false } = {}) {
  const db = new Map(), writes = [], events = {}, downloads = [];
  if (main !== undefined) db.set(STORAGE_KEY, main);
  if (ext !== undefined) db.set(EXT_STORAGE_KEY, ext);
  const clock = t.mock.timers;
  clock.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: new Date(start) });
  const storage = {
    fail: '', failedAttempts: 0,
    getItem(key) {
      if (denied) throw new Error('存储读取受限');
      return db.get(key) ?? null;
    },
    setItem(key, value) {
      if (key === this.fail) {
        this.failedAttempts++;
        throw new DOMException('quota', 'QuotaExceededError');
      }
      writes.push(key);
      db.set(key, value);
    },
    removeItem(key) { db.delete(key); }
  };
  function addEventListener(event, cb) { events[event] = cb; }
  const document = {
    addEventListener, documentElement: { dataset: {}, style: { setProperty() {} } }, body: { dataset: {} },
    getElementById() {}, querySelectorAll() { return []; }, createElement() { return { click() {} }; }
  };
  const location = new URL('https://workbench.test/');
  const history = {
    stack: [{ state: null, url: location.href }], cursor: 0,
    get entries() { return this.stack.slice(1).map(entry => entry.state.page); },
    get state() { return this.stack[this.cursor].state; },
    pushState(state, _, url) {
      this.stack.splice(++this.cursor, Infinity, { state, url: String(url) });
      location.href = url;
    },
    replaceState(state, _, url) { this.stack[this.cursor] = { state, url: String(url) }; location.href = url; },
    go(delta) {
      this.cursor += delta;
      const entry = this.stack[this.cursor];
      location.href = entry.url;
      events.popstate({ state: entry.state });
    }
  };
  const env = { document, window: { localStorage: storage, addEventListener, scrollTo() {} }, location, history, localStorage: storage };
  for (const [name, value] of Object.entries(env)) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => prev ? Object.defineProperty(globalThis, name, prev) : delete globalThis[name]);
  }
  t.mock.method(URL, 'createObjectURL', blob => { downloads.push(blob); return 'blob:test'; });
  async function load() {
    const { useWorkbench } = await import(`../src/composables/useWorkbench.js?test=${++instance}`);
    const wb = useWorkbench();
    wb.state.soundOn = false;
    return wb;
  }
  return { wb: await load(), load, events, db, writes, storage, downloads, clock,
    disk: () => parseBackup(db.get(STORAGE_KEY)), extensions: () => JSON.parse(db.get(EXT_STORAGE_KEY)),
    seconds(n) { for (let i = 0; i < n; i++) clock.tick(1000); } };
}

for (const main of ['  {"version":99, "custom": "原文"}\n', '{"todos": [', '']) {
  test(`read-only download preserves ${main.length} characters verbatim; explicit import recovers`, async t => {
    const { wb, downloads, db } = await fixture(t, { main });
    assert.equal(wb.storageBlocked.value, true);
    assert.equal(wb.addTodo('拒绝写入'), null);
    assert.equal(wb.exportBackupData(), true);
    assert.equal(await downloads[0].text(), main);
    assert.equal(db.get(STORAGE_KEY), main);
    assert.equal(await wb.importBackupFile(new Blob(['{}'])), false);
    assert.equal(db.get(STORAGE_KEY), main);
    assert.equal(await wb.importBackupFile(new Blob([JSON.stringify(defaultState())])), true);
    assert.equal(wb.storageBlocked.value, false);
    assert.ok(wb.addTodo('已恢复'));
    assert.equal(wb.exportBackupData(), true);
    assert.equal(parseBackup(await downloads[1].text()).todos[0].text, '已恢复');
  });
}

test('full bundle restores projects, notes, role and task edges without AI data or stale undo', async t => {
  const { wb, downloads, db, load } = await fixture(t);
  db.set(AGENT_STORAGE_KEY, 'private-marker');
  assert.ok(wb.applyRoleFrame('developer', { seedLinks: true }));
  assert.ok(wb.state.links.length);
  const task = wb.addTodo('月末', { date: '2027-01-31', recurrence: 'monthly' });
  assert.ok(wb.toggleTodo(task.id));
  const child = wb.extState.successors[task.id];
  assert.ok(child);
  const project = wb.addProject({ name: '合并', milestones: ['确认'] });
  wb.saveNoteRecord({ title: '一' });
  const id = wb.saveNoteRecord({ title: '二', folder: '归档', pinned: true });
  assert.equal(wb.state.notes[1].id, id);
  assert.ok(wb.exportBackupData({ full: true }));
  const text = await downloads[0].text();
  assert.doesNotMatch(text, /private-marker/);
  assert.ok(wb.clearAllData());
  assert.equal(wb.projectsList.value.length, 0);
  wb.removeNoteRecord(wb.saveNoteRecord({ title: '旧' }));
  const rev = wb.replacementRevision.value;
  assert.ok(await wb.importBackupFile(downloads[0]));
  assert.equal(wb.replacementRevision.value, rev + 1);
  assert.equal(wb.undoVisible.value, false);
  const restored = await load();
  assert.equal(restored.currentRole.value.id, 'developer');
  assert.equal(restored.projectsList.value[0].id, project.id);
  assert.equal(restored.extState.successors[task.id], child);
  assert.equal(restored.extState.monthlyAnchors[child], 31);
  assert.deepEqual(restored.getNoteMeta(id), { folder: '归档', pinned: true });
  assert.equal(restored.getNoteMeta(wb.state.notes[0].id).pinned, false);
});

test('bundle validation, storage failure and concurrent edits leave unrelated records intact', async t => {
  const { wb, db, downloads, storage, events } = await fixture(t);
  assert.ok(wb.exportBackupData({ full: true }));
  const bundle = JSON.parse(await downloads[0].text());
  wb.setMonthlyBudget(700);
  wb.addTodo('保留');
  const original = new Map(db);
  for (const patch of [{ bundleVersion: 2 }, { extState: { version: 9 } }, { extState: { projects: [{}] } }, { appearance: {} }]) {
    assert.equal(await wb.importBackupFile(new Blob([JSON.stringify({ ...bundle, ...patch })])), false);
    assert.deepEqual(db, original);
  }
  for (const key of [APPEARANCE_STORAGE_KEY, EXT_STORAGE_KEY, STORAGE_KEY]) {
    storage.fail = key;
    assert.equal(await wb.importBackupFile(downloads[0]), false);
    assert.deepEqual(db, original);
    assert.equal(wb.monthlyBudget.value, 700);
    assert.equal(wb.state.todos[0].text, '保留');
  }
  storage.fail = '';
  const pending = wb.importBackupFile(downloads[0]);
  db.set(EXT_STORAGE_KEY, JSON.stringify({ monthlyBudget: 800 }));
  events.storage({ key: EXT_STORAGE_KEY });
  assert.equal(await pending, false);
  assert.equal(wb.monthlyBudget.value, 800);
  assert.equal(db.get(STORAGE_KEY), original.get(STORAGE_KEY));
});

test('project payment and metadata writes roll back together; stale selections cannot pay twice', async t => {
  const { wb, storage, disk, extensions } = await fixture(t);
  const project = wb.addProject({ name: '订单', mode: 'client', amount: 41 });
  for (const key of [STORAGE_KEY, EXT_STORAGE_KEY]) {
    storage.fail = key;
    assert.equal(wb.recordProjectPaymentToLedger(project), false);
    assert.equal(wb.state.ledger.length, 0);
    assert.equal(extensions().projects[0].paidRecorded, false);
    assert.equal(wb.saveNoteRecord({ title: '拒绝', pinned: true }), false);
    assert.equal(wb.saveLinkRecord({ title: '拒绝', url: 'example.org', category: '工作' }), false);
    assert.deepEqual(extensions().noteMeta, {});
    assert.deepEqual(extensions().linkMeta, {});
  }
  storage.fail = '';
  assert.ok(wb.recordProjectPaymentToLedger(project));
  assert.equal(wb.recordProjectPaymentToLedger(project), false);
  assert.equal(disk().ledger.length, 1);
  assert.equal(extensions().projects[0].paidRecorded, true);
  wb.deleteProject(project.id);
  wb.addProject({ name: '后来' });
  wb.triggerUndo();
  assert.deepEqual(extensions().projects.map(p => p.name), ['订单', '后来']);
});

test('existing 41-milestone projects round-trip without disabling the companion store', async t => {
  const milestones = Array.from({ length: 41 }, (_, i) => ({ id: `ms-${i}`, text: `节点 ${i}`, done: i === 40 }));
  const ext = JSON.stringify({ projects: [{ id: 'old', name: '旧项目', milestones }] });
  const { wb, downloads, extensions } = await fixture(t, { ext });
  assert.equal(wb.addProjectMilestone('old', '超额'), false);
  assert.ok(wb.setMonthlyBudget(1200));
  assert.ok(wb.exportBackupData({ full: true }));
  assert.ok(wb.clearAllData());
  assert.ok(await wb.importBackupFile(downloads[0]));
  assert.deepEqual(extensions().projects[0].milestones, milestones);
  assert.equal(wb.monthlyBudget.value, 1200);
});

test('dashboard reorders visible neighbors even with a hidden block between them', async t => {
  const { wb, load } = await fixture(t);
  const [first, hidden, last] = wb.visibleBlocks.value;
  wb.toggleBlockVisible(hidden.id);
  wb.moveBlock(first.id, 1);
  assert.deepEqual((await load()).visibleBlocks.value.slice(0, 2).map(b => b.id), [last.id, first.id]);
});

test('storage access denial cannot produce a fake empty backup', async t => {
  const { wb, downloads } = await fixture(t, { denied: true });
  assert.equal(wb.exportBackupData(), false);
  assert.equal(downloads.length, 0);
  assert.equal(wb.clearAllData(), false);
});

test('failed paired writes do not strand subtasks or erase previous recurrence', async t => {
  const { wb, storage, db, disk } = await fixture(t);
  const opts = { recurrence: 'weekly', subtasks: [{ text: '复核' }] };
  storage.fail = EXT_STORAGE_KEY;
  assert.equal(wb.addTodo('失败', opts), null);
  assert.equal(wb.state.todos.length, 0);
  assert.equal(wb.archiveStandupReport({ markdown: '未写入' }), false);
  assert.equal(wb.reportArchive.value.length, 0);
  assert.match(wb.toastMessage.value, /失败/);
  storage.fail = STORAGE_KEY;
  assert.equal(wb.addTodo('也失败', opts), null);
  assert.equal(db.has(EXT_STORAGE_KEY), false);
  storage.fail = '';
  const task = wb.addTodo('保留', opts);
  const before = db.get(EXT_STORAGE_KEY);
  storage.fail = STORAGE_KEY;
  assert.equal(wb.deleteTodo(task.id), false);
  assert.equal(wb.clearAllData(), false);
  assert.equal(db.get(EXT_STORAGE_KEY), before);
  assert.equal(disk().todos[0].id, task.id);
  assert.equal(wb.getTaskRecurrence(task.id), 'weekly');
  assert.equal(wb.getSubtasks(task.id)[0].text, '复核');
  assert.equal(wb.storageBlocked.value, true);
  storage.fail = '';
  assert.ok(wb.clearAllData());
  assert.equal(wb.storageBlocked.value, false);
  assert.equal(wb.getSubtasks(task.id).length, 0);
});

test('extension snapshot detects conflicts both before and after a storage event', async t => {
  const { wb, db, extensions, events } = await fixture(t);
  const item = wb.addTodo('跨页');
  const raw = JSON.stringify({ recurrence: { [item.id]: 'daily' }, monthlyBudget: 555 });
  db.set(EXT_STORAGE_KEY, raw);
  assert.equal(wb.setMonthlyBudget(900), false);
  assert.equal(db.get(EXT_STORAGE_KEY), raw);
  assert.equal(wb.monthlyBudget.value, 555);
  assert.equal(wb.setMonthlyBudget(900), true);
  assert.equal(extensions().recurrence[item.id], 'daily');
  db.set(EXT_STORAGE_KEY, JSON.stringify({ ...extensions(), monthlyBudget: 440 }));
  events.storage({ key: EXT_STORAGE_KEY });
  assert.equal(wb.monthlyBudget.value, 440);
  assert.equal(wb.addSubtask(item.id, '子项'), true);
  assert.equal(extensions().monthlyBudget, 440);
  db.set(EXT_STORAGE_KEY, '{broken');
  events.storage({ key: EXT_STORAGE_KEY });
  assert.equal(wb.addSubtask(item.id, '不覆盖'), false);
  assert.equal(db.get(EXT_STORAGE_KEY), '{broken');
  assert.equal(wb.clearAllData(), true);
  assert.equal(wb.monthlyBudget.value, 3000);
});

test('undo merges removed tasks and metadata without losing a new timed task or its reminder', async t => {
  const { wb, disk, extensions } = await fixture(t);
  const a = wb.addTodo('已完成', { subtasks: [{ text: '明细' }] });
  wb.toggleTodo(a.id);
  assert.equal(wb.clearCompletedTodos(), true);
  assert.equal(extensions().subtasks[a.id], undefined);
  const b = wb.addTodo('项目周会', { date: '2027-02-01', time: '15:00', recurrence: 'weekly' });
  wb.triggerUndo();
  assert.deepEqual(new Set(disk().todos.map(row => row.id)), new Set([a.id, b.id]));
  assert.equal(disk().reminders[0].taskId, b.id);
  assert.equal(extensions().subtasks[a.id][0].text, '明细');
  assert.equal(extensions().recurrence[b.id], 'weekly');
  assert.ok(wb.deleteTodo(b.id));
  wb.triggerUndo();
  assert.equal(disk().reminders[0].taskId, b.id);
  assert.equal(wb.getTaskRecurrence(b.id), 'weekly');
});

test('undo keeps later note edits and links, and does not cross a replacement boundary', async t => {
  const { wb, disk } = await fixture(t);
  for (const title of ['A', 'B']) wb.saveNoteRecord({ title, body: 'original' });
  const [a, b] = wb.state.notes;
  wb.removeNoteRecord(a.id);
  wb.saveNoteRecord({ id: b.id, title: 'B', body: 'edited' });
  wb.saveNoteRecord({ title: 'C' });
  wb.triggerUndo();
  assert.deepEqual(disk().notes.map(n => n.body), ['original', 'edited', '']);
  wb.saveLinkRecord({ title: 'A', url: 'https://example.org' });
  wb.removeLinkRecord(wb.state.links[0].id);
  wb.saveLinkRecord({ title: 'B', url: 'https://example.com' });
  wb.triggerUndo();
  assert.deepEqual(disk().links.map(l => l.title), ['A', 'B']);
  wb.removeNoteRecord(b.id);
  assert.equal(await wb.importBackupFile(new Blob([JSON.stringify(defaultState())])), true);
  assert.equal(wb.undoVisible.value, false);
  wb.triggerUndo();
  assert.deepEqual(disk().notes, []);
  const task = wb.addTodo('清空前');
  wb.deleteTodo(task.id);
  assert.ok(wb.clearAllData());
  wb.triggerUndo();
  assert.deepEqual(disk().todos, []);
});

test('monthly recurrence clamps leap and common February and preserves original day after reload', async t => {
  const { wb, disk, load } = await fixture(t);
  for (const year of [2027, 2028]) {
    const task = wb.addTodo(`周期${year}`, { date: `${year}-01-31`, time: '16:00', recurrence: 'monthly' });
    wb.toggleTodo(task.id);
    const feb = disk().todos[0];
    assert.equal(feb.date, `${year}-02-${year === 2028 ? 29 : 28}`);
    assert.equal(disk().reminders.find(r => r.taskId === feb.id).date, feb.date);
  }
  const restored = await load();
  for (const task of disk().todos.filter(t => !t.done)) {
    restored.toggleTodo(task.id);
    assert.equal(disk().todos[0].date, `${task.date.slice(0, 4)}-03-31`);
  }
});

for (const switchTask of [false, true]) {
  test(`focus alert completes only the original task once and creates timed successor; switch=${switchTask}`, async t => {
    const { wb, disk, seconds } = await fixture(t);
    const a = wb.addTodo('读书', { date: '2027-01-31', time: '16:00', recurrence: 'daily', subtasks: [{ text: '笔记', done: true }] });
    wb.linkTaskToFocus(a.id);
    wb.setFocusDuration(1);
    wb.toggleFocusTimer();
    seconds(60);
    const [alert] = wb.activeAlerts.value;
    assert.equal(alert.taskId, a.id);
    let b;
    if (switchTask) {
      b = wb.addTodo('后续工作');
      wb.linkTaskToFocus(b.id);
      wb.toggleFocusTimer();
    }
    assert.equal(wb.handleAlert({ ...alert, dueAt: alert.dueAt - 1 }, 'complete-task'), false);
    assert.equal(wb.handleAlert(alert, 'complete-task'), true);
    assert.equal(wb.handleAlert(alert, 'complete-task'), false);
    const { todos, reminders, focus, pendingAlerts } = disk();
    assert.equal(focus.taskId, b?.id ?? null);
    assert.equal(focus.running, switchTask);
    assert.equal(pendingAlerts.length, 0);
    const successor = todos.find(task => !task.done && task.text === '读书');
    assert.equal(successor.date, '2027-02-01');
    assert.equal(reminders.length, 1);
    assert.equal(reminders[0].taskId, successor.id);
    assert.equal(wb.getSubtasks(successor.id)[0].done, false);
  });
}

test('focus updates the clock every second, persists twice per minute and flushes on exit/pause', async t => {
  const { wb, writes, events, disk, seconds, clock } = await fixture(t, { start: '2027-01-31T23:59:40' });
  wb.toggleFocusTimer();
  writes.length = 0;
  seconds(1);
  assert.equal(wb.focusClockText.value, '24:59');
  assert.equal(writes.length, 0);
  seconds(22);
  assert.equal(wb.studySecondsOn('2027-01-31'), 20);
  assert.equal(wb.studySecondsOn('2027-02-01'), 3);
  seconds(37);
  assert.equal(writes.filter(k => k === STORAGE_KEY).length, 2);
  assert.deepEqual(disk().study, { '2027-01-31': 20, '2027-02-01': 40 });
  seconds(8);
  document.hidden = true;
  events.visibilitychange();
  assert.equal(disk().study['2027-02-01'], 48);
  clock.tick(500);
  events.pagehide();
  assert.equal(disk().focus.creditRemainders['2027-02-01'], 500);
  clock.tick(500);
  wb.toggleFocusTimer();
  assert.equal(disk().study['2027-02-01'], 49);
  assert.equal(disk().focus.running, false);
});

test('restart between focus checkpoints recovers the elapsed interval exactly once', async t => {
  const { wb, disk, seconds, load } = await fixture(t);
  wb.toggleFocusTimer();
  seconds(43);
  assert.equal(disk().study['2027-01-31'], 30);
  const reopened = await load();
  assert.equal(disk().study['2027-01-31'], 43);
  reopened.setFocusDuration(10);
  assert.equal(disk().study['2027-01-31'], 43);
  assert.equal(disk().focus.remaining, 600);
});

test('monthly confirmations, skip, renewals and batches share one guard per template and month', async t => {
  const { wb, disk, writes, seconds } = await fixture(t, { start: '2027-01-31T23:59:59' });
  const rent = { name: '房租', frequency: 'monthly', amount: 2800, dayOfMonth: 31 };
  wb.addLedgerTemplate(rent);
  const [a] = wb.pendingMonthlyBills.value;
  assert.equal(wb.confirmMonthlyBill(a.id, '2027-02-01'), false);
  assert.ok(wb.confirmMonthlyBill(a.id));
  assert.equal(wb.confirmMonthlyBill(a.id), false);
  assert.equal(wb.applyLedgerTemplate(a), false);
  assert.equal(wb.skipMonthlyBill(a.id), false);
  assert.equal(wb.upcomingRenewals.value[0].nextDate, '2027-02-28');
  assert.equal(wb.currentMonthSummary.value.expense, 2800);
  wb.addLedgerTemplate(rent);
  const [b] = wb.pendingMonthlyBills.value;
  assert.notEqual(a.id, b.id);
  assert.equal(wb.skipMonthlyBill(b.id), true);
  assert.equal(wb.confirmMonthlyBill(b.id), false);
  assert.equal(wb.confirmAllMonthlyBills(), 0);
  seconds(1);
  await nextTick();
  assert.equal(wb.pendingMonthlyBills.value.length, 2);
  assert.match(wb.pendingMonthlyBills.value[0].statusLabel, /28 日/);
  assert.equal(wb.confirmAllMonthlyBills('2027-02-29'), 0);
  writes.length = 0;
  assert.equal(wb.confirmAllMonthlyBills('2027-02-27'), 2);
  assert.equal(wb.confirmAllMonthlyBills(), 0);
  assert.equal(disk().ledger.length, 3);
  assert.equal(disk().ledger[0].date, '2027-02-27');
  assert.equal(writes.filter(k => k === STORAGE_KEY).length, 1);
});

test('ledger posting, lastPosted and confirmation all roll back together on quota failure', async t => {
  const { wb, disk, storage } = await fixture(t);
  wb.addLedgerTemplate({ name: '订阅', amount: 18, frequency: 'monthly' });
  for (const key of [STORAGE_KEY, EXT_STORAGE_KEY]) {
    storage.fail = key;
    assert.equal(wb.confirmAllMonthlyBills(), 0);
    assert.equal(wb.pendingMonthlyBills.value.length, 1);
    assert.equal(disk().settings.ledgerTemplates[0].lastPosted, '');
    assert.deepEqual(disk().ledger, []);
  }
});

test('dependent task writes check both snapshots before storage events arrive', async t => {
  const { wb, db, disk, extensions } = await fixture(t);
  const item = wb.addTodo('任务');
  db.set(EXT_STORAGE_KEY, JSON.stringify({ recurrence: { [item.id]: 'daily' } }));
  assert.equal(wb.toggleTodo(item.id), false);
  assert.equal(disk().todos[0].done, false);
  assert.equal(wb.getTaskRecurrence(item.id), 'daily');
  assert.equal(wb.toggleTodo(item.id), true);
  assert.equal(disk().todos.length, 2);
  db.set(STORAGE_KEY, JSON.stringify(defaultState()));
  assert.equal(wb.addSubtask(item.id, '过期编辑'), false);
  assert.deepEqual(extensions().subtasks, {});
  assert.equal(wb.state.todos.length, 0);
  const next = wb.addTodo('继续');
  db.set(EXT_STORAGE_KEY, JSON.stringify({ recurrence: { [next.id]: 'weekly' } }));
  assert.equal(wb.deleteTodo(next.id), false);
  assert.equal(wb.getTaskRecurrence(next.id), 'weekly');
  assert.equal(disk().todos.length, 1);
});

test('reminder undo restores snooze but not an obsolete task schedule', async t => {
  const { wb, disk, seconds } = await fixture(t);
  assert.ok(wb.addCountdownTimer('pomo', 1));
  seconds(60);
  assert.ok(wb.handleAlert(wb.state.pendingAlerts[0], 'snooze'));
  const original = disk();
  wb.deleteReminderById(original.reminders[0].id);
  assert.equal(disk().pendingAlerts.length, 0);
  wb.triggerUndo();
  assert.deepEqual(disk().pendingAlerts, original.pendingAlerts);
  const task = wb.addTodo('确认时间', { date: '2027-01-31', time: '12:02' });
  seconds(60);
  const before = disk();
  assert.equal(before.pendingAlerts.length, 2);
  wb.deleteTodo(task.id);
  wb.triggerUndo();
  assert.deepEqual(disk().pendingAlerts, before.pendingAlerts);
  wb.deleteReminderById(disk().reminders.find(r => r.taskId === task.id).id);
  wb.toggleTodo(task.id);
  wb.triggerUndo();
  assert.equal(disk().reminders.some(r => r.taskId === task.id), false);
});

test('daily templates and auto-post use one write and distinguish income from expenses', async t => {
  const { wb, writes, disk, storage } = await fixture(t, { start: '2027-02-01T09:00:00' });
  const template = { name: '通勤', amount: 12, frequency: 'daily' };
  assert.ok(wb.addLedgerTemplate(template));
  assert.deepEqual(writes, [STORAGE_KEY]);
  assert.ok(wb.addLedgerTemplate({ ...template, frequency: 'weekday', type: 'income' }));
  assert.equal(writes.length, 2);
  assert.deepEqual(disk().ledger.map(r => r.type), ['income', 'expense']);
  assert.equal(wb.autoPostLedgerTemplates(), 0);
  assert.equal(writes.length, 2);
  storage.fail = STORAGE_KEY;
  assert.equal(wb.addLedgerTemplate({ ...template, name: '午餐' }), false);
  assert.equal(wb.state.ledger.length, 2);
  assert.equal(wb.state.settings.ledgerTemplates.length, 2);
  assert.match(wb.toastMessage.value, /保存失败/);
});

test('manual entries and two equal daily bills are independent; each template posts only once per date', async t => {
  const { wb, disk, load } = await fixture(t);
  const row = { note: '午餐', amount: 12, frequency: 'daily' };
  assert.ok(wb.addLedgerRecord(row));
  for (const name of ['公司', '家里']) assert.ok(wb.addLedgerTemplate({ ...row, name }));
  const data = disk();
  assert.equal(data.ledger.length, 3);
  assert.deepEqual(data.ledger.map(r => r.templateId), [...data.settings.ledgerTemplates.map(r => r.id), undefined]);
  data.settings.ledgerTemplates[0].lastPosted = '';
  assert.ok(await wb.importBackupFile(new Blob([JSON.stringify(data)])));
  const reopened = await load();
  assert.equal(reopened.autoPostLedgerTemplates(), 0);
  const [daily] = reopened.state.settings.ledgerTemplates;
  assert.equal(reopened.applyLedgerTemplate(daily), false);
  assert.equal(disk().ledger.length, 3);
  assert.ok(reopened.applyLedgerTemplate(daily, '2027-01-30'));
  assert.equal(reopened.applyLedgerTemplate(daily, '2027-01-30'), false);
  assert.ok(reopened.addLedgerTemplate({ ...row, name: '任意使用', frequency: 'manual' }));
  const [manual] = reopened.state.settings.ledgerTemplates;
  assert.ok(reopened.applyLedgerTemplate(manual));
  assert.ok(reopened.applyLedgerTemplate(manual));
  assert.equal(disk().ledger.length, 6);
});

test('project payment: delete and undo synchronize both stores, and old undo cannot double-pay', async t => {
  const { wb, disk, extensions, load, storage } = await fixture(t);
  const project = wb.addProject({ name: '订单', amount: 41 });
  assert.ok(wb.recordProjectPaymentToLedger(project));
  const [entry] = disk().ledger;
  assert.equal(entry.projectId, project.id);
  const reopened = await load();
  for (const key of [EXT_STORAGE_KEY, STORAGE_KEY]) {
    storage.fail = key;
    assert.equal(reopened.deleteLedgerRecord(entry.id), false);
    assert.deepEqual(disk().ledger, [entry]);
    assert.ok(extensions().projects[0].paidRecorded);
  }
  storage.fail = '';
  assert.ok(reopened.deleteLedgerRecord(entry.id));
  assert.equal(extensions().projects[0].paidRecorded, false);
  assert.equal(extensions().projects[0].paidAt, 0);
  assert.equal(disk().ledger.length, 0);
  reopened.updateProject(project.id, { name: '改名' });
  reopened.triggerUndo();
  assert.deepEqual(disk().ledger, [entry]);
  assert.equal(extensions().projects[0].name, '改名');
  assert.ok(extensions().projects[0].paidRecorded);
  assert.ok(reopened.deleteLedgerRecord(entry.id));
  assert.ok(reopened.recordProjectPaymentToLedger(project));
  reopened.triggerUndo();
  assert.equal(disk().ledger.length, 1);
  assert.notEqual(disk().ledger[0].id, entry.id);
});

test('a main-only restore cannot double-pay on undo or leave a restored project paid without its income', async t => {
  const { wb, db, disk, extensions } = await fixture(t);
  const project = wb.addProject({ name: '回款', amount: 55 });
  assert.ok(wb.recordProjectPaymentToLedger(project));
  const backup = new Blob([db.get(STORAGE_KEY)]);
  const [entry] = disk().ledger;
  assert.ok(wb.deleteLedgerRecord(entry.id));
  assert.ok(await wb.importBackupFile(backup));
  assert.ok(wb.deleteLedgerRecord(entry.id));
  assert.ok(wb.recordProjectPaymentToLedger(project));
  wb.triggerUndo();
  assert.equal(disk().ledger.length, 1);
  assert.ok(wb.deleteProject(project.id));
  assert.ok(wb.updateLedgerRecord(disk().ledger[0].id, { type: 'expense' }));
  wb.triggerUndo();
  assert.equal(extensions().projects[0].paidRecorded, false);
});

test('an unreadable companion cannot be bypassed by deleting or unlinking project income', async t => {
  const { wb, load, db, disk, extensions } = await fixture(t);
  const project = wb.addProject({ name: '回款', amount: 55 });
  assert.ok(wb.recordProjectPaymentToLedger(project));
  const [entry] = disk().ledger;
  const future = JSON.stringify({ ...extensions(), version: 99 });
  db.set(EXT_STORAGE_KEY, future);
  const reopened = await load();
  assert.equal(reopened.updateLedgerRecord(entry.id, { type: 'expense' }), false);
  assert.equal(reopened.deleteLedgerRecord(entry.id), false);
  assert.deepEqual(disk().ledger, [entry]);
  assert.equal(db.get(EXT_STORAGE_KEY), future);
  assert.ok(reopened.addLedgerRecord({ amount: 40, note: '普通记账' }));
});

test('editing a payment preserves identity; converting to an expense releases only its own project', async t => {
  const { wb, disk, extensions } = await fixture(t);
  const a = wb.addProject({ name: '同名', amount: 10 });
  const b = wb.addProject({ name: '同名', amount: 10 });
  for (const p of [a, b]) assert.ok(wb.recordProjectPaymentToLedger(p));
  const [entry] = disk().ledger;
  assert.ok(wb.updateLedgerRecord(entry.id, { note: '更新' }));
  assert.equal(disk().ledger[0].projectId, b.id);
  assert.ok(wb.updateLedgerRecord(entry.id, { type: 'expense' }));
  assert.equal(disk().ledger[0].projectId, undefined);
  assert.deepEqual(extensions().projects.map(p => p.paidRecorded), [false, true]);
});

test('snoozed focus A survives B, including reload and completing task B', async t => {
  const { wb, seconds, disk, load } = await fixture(t);
  const [a, b] = ['甲', '乙'].map(text => wb.addTodo(text));
  for (const row of [a, b]) {
    wb.linkTaskToFocus(row.id);
    assert.ok(wb.setFocusDuration(1, { start: true }));
    seconds(60);
    if (row === a) assert.ok(wb.handleAlert(wb.activeAlerts.value[0], 'snooze'));
  }
  const pending = disk().pendingAlerts;
  assert.equal(pending.length, 2);
  assert.notEqual(pending[0].sourceId, pending[1].sourceId);
  const reloaded = await load();
  assert.deepEqual(reloaded.activeAlerts.value.map(x => x.taskId), [b.id]);
  assert.ok(reloaded.handleAlert(reloaded.activeAlerts.value[0], 'complete-task'));
  assert.deepEqual(disk().pendingAlerts, [pending[0]]);
  assert.ok(disk().todos.find(x => x.id === b.id).done);
  assert.equal(disk().todos.find(x => x.id === a.id).done, false);
});

test('expired legacy focus with a blank label settles once, and due reminders fill only free slots', async t => {
  const { wb: current, seconds, disk } = await fixture(t);
  current.setFocusDuration(1, { start: true });
  const saved = disk();
  saved.focus.text = '  ';
  assert.ok(await current.importBackupFile(new Blob([JSON.stringify(saved)])));
  seconds(60);
  assert.equal(disk().focus.running, false);
  assert.ok(disk().pendingAlerts[0].text.trim());
  assert.equal(disk().study['2027-01-31'], 60);
  current.setFocusDuration(1, { start: true });
  const timer = makeTimer('custom', 1);
  current.state.reminders = Array.from({ length: 500 }, (_, i) => ({ ...timer, id: `timer-${i}` }));
  seconds(60);
  assert.equal(disk().pendingAlerts.length, 501);
  assert.equal(disk().reminders.filter(r => r.enabled).length, 1);
  assert.ok(current.handleAlert(current.state.pendingAlerts[0], 'ack'));
  seconds(1);
  assert.equal(disk().reminders.filter(r => r.enabled).length, 0);
  assert.equal(disk().pendingAlerts.length, 501);
  assert.equal(disk().study['2027-01-31'], 120);
});

test('bookmark identity isolates anchors, follows URL edits and survives undo and reload', async t => {
  const { wb, load } = await fixture(t);
  const url = 'https://docs.test/#';
  for (const title of ['a', 'b']) assert.ok(wb.saveLinkRecord({ title, url: url + title, desc: title }));
  const [a, b] = wb.state.links;
  wb.recordLinkVisit(a.url, a.id);
  wb.toggleLinkPin(a.url, a.id);
  assert.equal(wb.getLinkMeta(a.url, a.id).desc, 'a');
  assert.equal(wb.getLinkMeta(b.url, b.id).visits, 0);
  assert.equal(wb.getLinkMeta(b.url, b.id).pinned, false);
  assert.ok(wb.saveLinkRecord({ ...a, url: b.url }));
  wb.removeLinkRecord(a.id);
  wb.recordLinkVisit(b.url, b.id);
  wb.triggerUndo();
  const restored = await load();
  const items = restored.state.links.map(l => restored.getLinkMeta(l.url, l.id));
  assert.deepEqual(items.map(x => [x.desc, x.pinned, x.visits]), [['a', true, 1], ['b', false, 1]]);
});

test('legacy URL metadata transfers once, not to every fragment or a future re-add', async t => {
  const { wb, load, db } = await fixture(t);
  const url = 'https://docs.test/path';
  assert.ok(wb.saveLinkRecord({ title: '旧', url }));
  db.set(EXT_STORAGE_KEY, JSON.stringify({ linkMeta: { [url]: { pinned: true, visits: 5, desc: '历史' } } }));
  const reopened = await load();
  const [old] = reopened.state.links;
  assert.equal(reopened.getLinkMeta(url).visits, 5);
  assert.ok(reopened.saveLinkRecord({ title: '新', url: `${url}#b` }));
  const second = reopened.state.links[1];
  assert.equal(reopened.getLinkMeta(second.url, second.id).visits, 0);
  reopened.recordLinkVisit(url, old.id);
  assert.equal(reopened.getLinkMeta(url, old.id).visits, 6);
  reopened.removeLinkRecord(old.id);
  assert.ok(reopened.saveLinkRecord({ title: '再加', url }));
  assert.equal(reopened.getLinkMeta(url).visits, 0);
});

test('deleted legacy bookmark metadata never binds to a new URL match or preset', async t => {
  const urls = ['https://docs.test/a', 'https://docs.test/b'];
  const linkMeta = Object.fromEntries(urls.map(url => [url, { pinned: true, visits: 7 }]));
  const { wb, load } = await fixture(t, { ext: JSON.stringify({ linkMeta }) });
  assert.ok(wb.saveLinkRecord({ title: '甲', url: urls[0] + '#other' }));
  assert.equal(wb.importWebsitePresets([{ title: '乙', url: urls[1] }]), 1);
  const reopened = await load();
  for (const link of reopened.state.links) assert.equal(reopened.getLinkMeta(link.url, link.id).visits, 0);
});

test('navigation deduplicates history, guards unsaved work, clears targets and closes drawer on back', async t => {
  const { wb, events } = await fixture(t);
  wb.goto('home');
  wb.goto('notes');
  wb.goto('notes');
  assert.deepEqual(history.entries, ['notes']);
  const stop = wb.registerPageGuard(() => false);
  assert.equal(wb.openEntity({ page: 'ledger', kind: 'ledger', entityId: 31 }), false);
  assert.equal(wb.currentPage.value, 'notes');
  assert.equal(wb.focusEntity.value.id, null);
  events.popstate({ state: { page: 'home' } });
  assert.equal(wb.currentPage.value, 'notes');
  stop();
  wb.openEntity({ page: 'todo', kind: 'task', entityId: 12 });
  const first = wb.focusEntity.value;
  wb.openEntity({ page: 'todo', kind: 'task', entityId: 13 });
  wb.consumeFocusEntity(first);
  assert.equal(wb.focusEntity.value.id, 13);
  wb.mobileDrawerOpen.value = true;
  events.popstate({ state: { page: 'notes' } });
  assert.equal(wb.currentPage.value, 'notes');
  assert.equal(wb.focusEntity.value.id, null);
  assert.equal(wb.mobileDrawerOpen.value, false);
});

test('leaving before a lazy view mounts discards only the superseded prefill', async t => {
  const { wb } = await fixture(t);
  const shortcut = text => ({ kind: 'prefill', page: 'todo', payload: { text } });
  assert.ok(wb.execShortcut(shortcut('旧的预填')));
  assert.equal(wb.prefillState.todo.text, '旧的预填');
  wb.goto('home');
  wb.goto('todo');
  assert.equal(wb.consumePrefill('todo'), null);
  assert.ok(wb.execShortcut(shortcut('新的预填')));
  assert.equal(wb.consumePrefill('todo').text, '新的预填');
  assert.equal(wb.consumePrefill('todo'), null);
});

test('back interrupts an unfinished view transition including its queued destination', async t => {
  const { wb, events } = await fixture(t);
  wb.goto('todo');
  const pending = [];
  document.startViewTransition = cb => ({ finished: new Promise(resolve => pending.push(() => { cb(); resolve(); })) });
  wb.goto('notes');
  wb.goto('ledger');
  events.popstate({ state: { page: 'home' } });
  for (const finish of pending) { finish(); await nextTick(); }
  assert.equal(wb.currentPage.value, 'home');
  assert.deepEqual(history.entries, ['todo']);
});

test('a failed guard restores the history cursor, not a new page; guarded commits cannot race edits', async t => {
  const { wb } = await fixture(t);
  for (const page of ['notes', 'todo', 'ledger']) wb.goto(page);
  history.go(-2);
  let ready = false;
  wb.registerPageGuard(() => ready);
  history.go(1);
  assert.equal(history.cursor, 1);
  assert.deepEqual(history.entries, ['notes', 'todo', 'ledger']);
  history.go(-1);
  assert.equal(history.cursor, 1);
  ready = true;
  document.startViewTransition = () => assert.fail('guarded navigation must commit synchronously');
  assert.ok(wb.goto('me'));
  assert.equal(wb.currentPage.value, 'me');
});

test('role changes, widget visibility and layout resets compensate failed writes', async t => {
  const { wb, db, storage, load } = await fixture(t);
  const original = new Map(db);
  for (const key of ['lime-blocks-layout-v2', STORAGE_KEY, EXT_STORAGE_KEY]) {
    storage.fail = key;
    assert.equal(wb.applyRoleFrame('developer', { seedLinks: true }), false);
    assert.equal(wb.state.links.length, 0);
    assert.equal(wb.currentRole.value.id, 'general');
    assert.deepEqual(db, original);
  }
  storage.fail = '';
  assert.ok(wb.addTodo('存储恢复'));
  storage.fail = EXT_STORAGE_KEY;
  assert.equal(wb.applyRoleFrame('developer'), false);
  storage.fail = '';
  assert.ok(wb.applyRoleFrame('developer'));
  assert.equal(wb.storageBlocked.value, false);
  wb.toggleBlockVisible('notes');
  wb.setBlockSpan('tasks', 12);
  assert.ok(wb.updateAppearance({ widgets: { ...wb.appearance.widgets, quick: false } }));
  const before = new Map(db);
  for (const key of [EXT_STORAGE_KEY, APPEARANCE_STORAGE_KEY]) {
    storage.fail = key;
    assert.equal(wb.resetBlocksLayout(), false);
    assert.deepEqual(db, before);
    assert.equal(wb.isBlockVisible('notes'), false);
    assert.equal(wb.appearance.widgets.quick, false);
  }
  storage.fail = '';
  assert.ok(wb.resetBlocksLayout());
  const latest = await load();
  assert.equal(latest.isBlockVisible('notes'), true);
  assert.equal(latest.appearance.widgets.quick, true);
  assert.ok(latest.applyRoleFrame('freelance'));
  assert.equal(latest.visibleBlocks.value[3].id, 'charts');
});

test('a custom layout matching another preset stays custom across reloads until explicit reset', async t => {
  const { wb, load, downloads } = await fixture(t);
  wb.moveBlock('notes', -1);
  wb.toggleBlockVisible('charts');
  wb.toggleBlockVisible('ledger');
  const desired = wb.visibleBlocks.value.map(b => b.id);
  const desiredRole = await load();
  assert.ok(desiredRole.applyRoleFrame('developer'));
  assert.ok(desiredRole.exportBackupData({ full: true }));
  assert.ok(desiredRole.resetBlocksLayout());
  assert.ok(await desiredRole.importBackupFile(downloads[0]));
  assert.ok((await load()).applyRoleFrame('general'));
  assert.deepEqual((await load()).visibleBlocks.value.map(b => b.id), desired);
});

test('new dashboards lead with daily work; role changes preserve saved layout, hidden items and opt-in links', async t => {
  const { wb, load } = await fixture(t);
  assert.deepEqual(wb.visibleBlocks.value.slice(0, 2).map(b => b.id), ['tasks', 'reminders']);
  assert.ok(wb.offWorkStatus.value.isRest);
  wb.moveBlock('tasks', 1);
  wb.setBlockSpan('tasks', 12);
  wb.toggleBlockVisible('links');
  const saved = wb.visibleBlocks.value.map(b => [b.id, b.span]);
  const latest = await load();
  assert.ok(latest.applyRoleFrame('developer'));
  assert.deepEqual(latest.visibleBlocks.value.map(b => [b.id, b.span]), saved);
  assert.equal(latest.state.links.length, 0);
  latest.resetBlocksLayout();
  assert.deepEqual(latest.visibleBlocks.value.slice(0, 2).map(b => b.id), ['tasks', 'reminders']);
});

test('quota failure backs off heartbeats and recovers credits without double counting', async t => {
  const { wb, storage, disk, seconds } = await fixture(t);
  wb.state.study['2027-01-31'] = 55;
  wb.toggleFocusTimer();
  seconds(5);
  assert.equal(wb.studyTodayMinutes.value, 1);
  storage.fail = STORAGE_KEY;
  seconds(54);
  assert.equal(storage.failedAttempts, 1);
  assert.equal(disk().study['2027-01-31'], 55);
  storage.fail = '';
  seconds(1);
  assert.equal(disk().study['2027-01-31'], 115);
  assert.equal(wb.storageBlocked.value, false);
});

test('same-millisecond substeps and archives are distinct, and clear removes the draft', async t => {
  const { wb, db } = await fixture(t);
  const { id } = wb.addTodo('事项');
  for (const name of ['A', 'B']) wb.addSubtask(id, name);
  wb.removeSubtask(id, wb.getSubtasks(id)[0].id);
  wb.addSubtask(id, 'C');
  assert.equal(new Set(wb.getSubtasks(id).map(s => s.id)).size, 2);
  wb.archiveStandupReport({ markdown: '日报' });
  wb.archiveStandupReport({ markdown: '周报', range: 'week' });
  assert.equal(new Set(wb.reportArchive.value.map(r => r.id)).size, 2);
  wb.standupDraft.blockers = '草稿';
  await nextTick();
  assert.ok(db.has('lime-standup-draft-v1'));
  assert.ok(wb.clearAllData());
  await nextTick();
  assert.equal(db.has('lime-standup-draft-v1'), false);
  assert.equal(db.has(EXT_STORAGE_KEY), false);
});

test('recurrence links actual successors, not unrelated tasks with matching titles', async t => {
  const { wb, disk, load } = await fixture(t);
  const a = wb.addTodo('回访', { recurrence: 'daily', tag: '客户 A' });
  const b = wb.addTodo('回访', { date: '2027-02-01', tag: '客户 B' });
  assert.ok(wb.toggleTodo(a.id));
  const c = disk().todos[0];
  assert.equal(c.date, '2027-02-01');
  assert.equal(c.tag, '客户 A');
  assert.equal(wb.getTaskRecurrence(c.id), 'daily');
  assert.equal(wb.getTaskRecurrence(b.id), 'none');
  const again = await load();
  assert.ok(again.updateTodo(c.id, { text: '二次回访' }));
  assert.ok(again.toggleTodo(a.id));
  assert.ok(again.toggleTodo(a.id));
  assert.equal(disk().todos.length, 3);
});

test('legacy duplicate task IDs never lose shared metadata via bulk delete or edits', async t => {
  const raw = defaultState();
  raw.todos = [{ id: 1, text: 'A', done: true }, { id: 1, text: 'B', done: false }];
  const ext = JSON.stringify({ subtasks: { 1: [{ text: '共享' }] } });
  const { wb, db } = await fixture(t, { main: JSON.stringify(raw), ext });
  assert.equal(wb.clearCompletedTodos(), false);
  assert.equal(wb.updateTodo(1, { text: 'C' }), false);
  assert.equal(wb.deleteTodo(1), false);
  assert.equal(wb.toggleTodo(1), false);
  assert.equal(db.get(STORAGE_KEY), JSON.stringify(raw));
  assert.equal(db.get(EXT_STORAGE_KEY), ext);
});

test('focus command changes duration and starts in one commit, crediting the previous session', async t => {
  const { wb, writes, storage, seconds, disk } = await fixture(t);
  assert.ok(wb.toggleFocusTimer());
  seconds(12);
  const intent = { kind: 'focus', payload: { minutes: 15 } };
  storage.fail = STORAGE_KEY;
  assert.equal(wb.execIntent(intent), false);
  assert.equal(wb.state.focus.running, true);
  assert.equal(wb.state.focus.total, 1500);
  storage.fail = '';
  writes.length = 0;
  assert.equal(wb.execIntent(intent), true);
  assert.deepEqual(writes, [STORAGE_KEY]);
  assert.equal(disk().focus.total, 900);
  assert.equal(disk().focus.running, true);
  assert.equal(disk().study['2027-01-31'], 12);
});

test('task IDs from orphaned extensions cannot leak a previous checklist or suppress recurrence', async t => {
  const id = new Date('2027-01-31T12:00:00').getTime();
  const ext = JSON.stringify({ subtasks: { [id]: [{ text: '旧步骤' }] }, recurrence: { [id + 2]: 'daily' } });
  const { wb, disk } = await fixture(t, { ext });
  const task = wb.addTodo('新任务', { recurrence: 'daily' });
  assert.deepEqual(wb.getSubtasks(task.id), []);
  assert.ok(wb.toggleTodo(task.id));
  assert.notEqual(disk().todos[0].id, id + 2);
});

test('failed clipboard fallback is reported accurately and removes its temporary input', async t => {
  const { wb } = await fixture(t);
  let removed = 0;
  document.body.appendChild = () => {};
  document.createElement = () => ({ style: {}, select() {}, remove() { removed++; } });
  document.execCommand = () => false;
  assert.equal(await wb.copyText('内容'), false);
  document.execCommand = () => { throw new Error('clipboard unavailable'); };
  assert.equal(await wb.copyText('内容'), false);
  document.execCommand = () => true;
  assert.equal(await wb.copyText('内容'), true);
  assert.equal(removed, 3);
});

test('standup drafts round-trip all input and a long report does not silently replace an archive', async t => {
  const { wb, load } = await fixture(t);
  const draft = { highlights: '事'.repeat(400), blockers: '建议'.repeat(300) };
  Object.assign(wb.standupDraft, draft);
  await nextTick();
  assert.deepEqual((await load()).standupDraft, draft);
  assert.equal(wb.archiveStandupReport({ markdown: '原文' }), true);
  assert.equal(wb.archiveStandupReport({ markdown: '新'.repeat(20001) }), false);
  assert.equal(wb.reportArchive.value[0].markdown, '原文');
});
