import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRenderer, nextTick } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { STORAGE_KEY } from '../js/storage.js';
import { EXT_STORAGE_KEY } from '../js/extension-store.js';
import { NOTE_TEMPLATES } from '../js/roles.js';

// Run the actual editor, navigation guards and storage transactions in memory.
const url = new URL('../src/views/NotesView.vue', import.meta.url);
const { descriptor } = parse(await readFile(url, 'utf8'), { filename: url.pathname });
const { content } = compileScript(descriptor, { id: 'notes' });
const dataUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const source = content.replace(/from ['"]([^'"]+)['"]/g, (_, path) => {
  const target = path.endsWith('useWorkbench.js') ? dataUrl('export const useWorkbench = () => window.wb;')
    : path.endsWith('.vue') ? dataUrl('export default {};')
    : path === 'vue' ? import.meta.resolve('vue') : new URL(path, url).href;
  return `from '${target}'`;
});
const Notes = (await import(dataUrl(`${source}\n//# sourceURL=${url.href}`))).default;
const renderer = createRenderer({ createComment: () => ({}), insert() {}, remove() {} });
let instance = 0;

async function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const db = new Map();
  const storage = {
    fail: '',
    getItem: key => db.get(key) ?? null,
    setItem(key, value) {
      if (key === this.fail) throw new DOMException('quota', 'QuotaExceededError');
      db.set(key, value);
    },
    removeItem: key => db.delete(key)
  };
  const document = Object.assign(new EventTarget(), {
    documentElement: { dataset: {}, style: { setProperty() {} } }, body: { dataset: {} },
    getElementById() {}, querySelectorAll() { return []; }
  });
  const window = Object.assign(new EventTarget(), { localStorage: storage, scrollTo() {} });
  const location = new URL('https://example.test/?page=notes');
  const history = { pushState(_state, _title, url) { location.href = url; } };
  const env = { window, document, localStorage: storage, location, history };
  const previous = {};
  for (const [name, value] of Object.entries(env)) {
    previous[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  let app;
  function unmount() { app?.unmount(); app = null; }
  t.after(() => {
    unmount();
    for (const name of Object.keys(env)) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
      else delete globalThis[name];
    }
  });
  const { useWorkbench } = await import(`../src/composables/useWorkbench.js?notes=${++instance}`);
  const wb = window.wb = useWorkbench();
  const a = wb.saveNoteRecord({ title: 'A', body: 'original' });
  const b = wb.saveNoteRecord({ title: 'B', body: 'second', folder: '技术沉淀' });
  let view;
  app = renderer.createApp({ setup() {
    view = Notes.setup({}, { expose() {} });
    return () => null;
  } });
  app.mount({});
  const disk = () => JSON.parse(db.get(STORAGE_KEY)).notes;
  return { view, wb, storage, a, b, disk, unmount, leave: () => wb.goto('home'),
    focus(id) { wb.openEntity({ page: 'notes', kind: 'note', entityId: id }); return nextTick(); } };
}

test('filtering to zero notes then clearing never replaces the current editor', async t => {
  const { view, a, disk } = await fixture(t);
  view.draft.body = 'draft';
  view.query.value = 'missing';
  await nextTick();
  assert.equal(view.filteredNotes.value.length, 0);
  view.query.value = '';
  await nextTick();
  assert.equal(view.draft.body, 'draft');
  view.activeFolder.value = '技术沉淀';
  await nextTick();
  view.activeFolder.value = '全部';
  await nextTick();
  assert.equal(view.draft.id, a);
  assert.equal(view.draft.body, 'draft');
  assert.equal(view.isDirty.value, true);
  assert.equal(disk()[0].body, 'original');
});

for (const [action, change] of Object.entries({
  select: ({ view, b }) => view.selectNote(view.filteredNotes.value.find(n => n.id === b)),
  blank: ({ view }) => view.createNewBlank(),
  template: ({ view }) => view.createFromTemplate(NOTE_TEMPLATES[0]),
  palette: ({ focus, b }) => focus(b),
  delete: ({ view, a }) => view.removeSelectedNote(view.filteredNotes.value.find(n => n.id === a))
})) {
  test(`${action} keeps the active draft on storage rollback and allows a retry`, async t => {
    const f = await fixture(t);
    const { view, storage, a, disk } = f;
    view.draft.body = 'latest';
    storage.fail = STORAGE_KEY;
    await change(f);
    await nextTick();
    assert.equal(view.draft.id, a);
    assert.equal(view.draft.body, 'latest');
    assert.equal(view.isDirty.value, true);
    assert.ok(view.saveError.value);
    assert.equal(disk()[0].body, 'original');
    storage.fail = '';
    assert.equal(view.saveCurrentNote(), true);
    assert.equal(disk()[0].body, 'latest');
    assert.equal(view.isDirty.value, false);
  });
}

test('palette reselect cannot refill from a stale hit; moving to B saves the latest A', async t => {
  const { view, wb, focus, a, b, disk } = await fixture(t);
  view.draft.body = 'latest';
  view.query.value = 'missing';
  await focus(String(a));
  assert.equal(view.draft.body, 'latest');
  assert.equal(view.query.value, '');
  assert.equal(wb.focusEntity.value.id, null);
  await focus(b);
  assert.equal(view.draft.id, b);
  assert.equal(view.draft.body, 'second');
  assert.equal(disk()[0].body, 'latest');
});

test('saving a dirty editor preserves the independently changed pin', async t => {
  const { view, wb, a } = await fixture(t);
  view.draft.body = 'edited';
  wb.toggleNotePin(a);
  assert.equal(view.saveCurrentNote(), true);
  assert.equal(wb.getNoteMeta(a).pinned, true);
});

test('reselect uses current data when clean; stale dirty drafts cannot overwrite a newer note', async t => {
  const { view, wb, a, focus, leave, disk } = await fixture(t);
  wb.saveNoteRecord({ id: a, title: 'A', body: 'updated elsewhere' });
  await focus(a);
  assert.equal(view.draft.body, 'updated elsewhere');
  view.draft.body = 'my changes';
  wb.saveNoteRecord({ id: a, title: 'A', body: 'newer version' });
  assert.equal(view.saveCurrentNote(), false);
  assert.equal(leave(), false);
  assert.equal(view.draft.body, 'my changes');
  assert.equal(disk()[0].body, 'newer version');
  view.discardChanges();
  wb.acceptConfirm();
  assert.equal(view.draft.body, 'newer version');
  assert.equal(leave(), true);
});

test('reverting local edits reveals a concurrent update instead of labeling stale text synced', async t => {
  const { view, wb, a } = await fixture(t);
  view.draft.body = 'local';
  wb.saveNoteRecord({ id: a, title: 'A', body: 'new version' });
  await nextTick();
  assert.equal(view.draft.body, 'local');
  view.draft.body = 'original';
  await nextTick();
  assert.equal(view.draft.body, 'new version');
  assert.equal(view.isDirty.value, false);
});

test('blank, template and selection reveal the editor after Vue updates', async t => {
  const { view, b, focus } = await fixture(t);
  const events = [];
  assert.ok(view.titleInput, 'title input is a focus target');
  view.titleInput.value = {
    focus() { events.push(['focus', view.draft.title]); },
    scrollIntoView() { events.push(['scroll', view.draft.title]); }
  };
  view.viewMode.value = 'preview';
  view.createNewBlank();
  await nextTick();
  assert.notEqual(view.viewMode.value, 'preview');
  assert.deepEqual(events.splice(0).sort(), [['focus', ''], ['scroll', '']]);
  view.createFromTemplate(NOTE_TEMPLATES[0]);
  await nextTick();
  assert.deepEqual(events.splice(0).sort(), [['focus', '项目对齐会议纪要'], ['scroll', '项目对齐会议纪要']]);
  await focus(b);
  await nextTick();
  assert.deepEqual(events.splice(0).sort(), [['focus', 'B'], ['scroll', 'B']]);
});

test('deleting an active note keeps the most recent edits available to undo', async t => {
  const { view, wb, a, disk } = await fixture(t);
  view.draft.body = 'latest';
  view.removeSelectedNote(view.filteredNotes.value.find(n => n.id === a));
  assert.equal(disk().length, 1);
  wb.triggerUndo();
  assert.equal(disk()[0].body, 'latest');
});

test('route changes, Back and reload save or block, including a new untitled draft', async t => {
  const { wb, view, storage, leave, disk } = await fixture(t);
  assert.equal(leave(), true);
  wb.goto('notes');
  view.createNewBlank();
  view.draft.body = 'untitled';
  storage.fail = EXT_STORAGE_KEY;
  assert.equal(leave(), false);
  window.dispatchEvent(Object.assign(new Event('popstate'), { state: { page: 'todo' } }));
  assert.equal(wb.currentPage.value, 'notes');
  const reload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  assert.equal(reload(), false);
  assert.equal(view.draft.body, 'untitled');
  storage.fail = '';
  assert.equal(reload(), true);
  assert.equal(disk().at(-1).body, 'untitled');
  assert.equal(disk().length, 3);
  view.draft.body = 'second edit';
  assert.equal(leave(), true);
  assert.equal(wb.currentPage.value, 'home');
  assert.equal(disk().at(-1).body, 'second edit');
  assert.equal(disk().length, 3);
});

test('unmount unregisters all guards without retrying a failed draft', async t => {
  const { view, storage, leave, disk, unmount } = await fixture(t);
  view.draft.body = 'not saved';
  storage.fail = STORAGE_KEY;
  assert.equal(leave(), false);
  storage.fail = '';
  unmount();
  assert.equal(leave(), true);
  window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  assert.equal(disk()[0].body, 'original');
});

test('replacing the workspace and unmounting does not resurrect the old note', async t => {
  const { view, wb, unmount, disk } = await fixture(t);
  view.draft.body = 'old draft';
  assert.equal(wb.clearAllData(), true);
  unmount();
  assert.deepEqual(disk(), []);
});
