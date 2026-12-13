import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workbenchShortcut } from '../js/keyboard.js';

const ctrlK = { key: 'k', ctrlKey: true };

test('Ctrl/Cmd+K toggles the command palette, but cannot take over another editor or modal', () => {
  for (const event of [ctrlK, { key: 'K', metaKey: true }]) {
    assert.equal(workbenchShortcut(event), 'command');
    for (const target of [
      { tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' },
      { isContentEditable: true }, { closest: selector => selector === '[role="textbox"]' }
    ]) {
      assert.equal(workbenchShortcut({ ...event, target }), null);
      assert.equal(workbenchShortcut({ ...event, target }, 'command'), 'command');
      assert.equal(workbenchShortcut({ key: 'n', target }), null);
    }
    for (const layer of ['task', 'ledger', 'notifications', 'confirm', 'shortcuts', 'break', 'drawer']) {
      assert.equal(workbenchShortcut(event, layer), null);
    }
  }
  assert.equal(workbenchShortcut({ ...ctrlK, altKey: true }), null);
  assert.equal(workbenchShortcut({ ...ctrlK, shiftKey: true }), null);
});

test('composing, repeated and already handled keystrokes never run global actions', () => {
  for (const flags of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }, { repeat: true }]) {
    assert.equal(workbenchShortcut({ ...ctrlK, ...flags }), null);
    assert.equal(workbenchShortcut({ ...ctrlK, ...flags }, 'command'), null);
    assert.equal(workbenchShortcut({ key: 'Escape', ...flags }, 'confirm', true), null);
    assert.equal(workbenchShortcut({ key: 'n', ...flags }), null);
    assert.equal(workbenchShortcut({ key: 't', ...flags }, null, true), null);
  }
});

test('a dialog or drawer owns Escape before a pending chord and blocks background shortcuts', () => {
  for (const layer of ['drawer', 'task', 'ledger', 'notifications', 'confirm', 'shortcuts', 'break', 'command']) {
    for (const key of ['?', 'n', 'g', 'f', 'r', 'd', 't']) {
      assert.equal(workbenchShortcut({ key }, layer, true), null);
    }
    assert.equal(workbenchShortcut({ key: 'Escape' }, layer, true), 'dismiss');
  }
  assert.equal(workbenchShortcut({ key: 'Escape' }, null, true), 'cancel-chord');
  assert.equal(workbenchShortcut({ key: 'Escape' }), null);
});

test('unmodified shortcuts and G navigation still resolve when the page owns the keyboard', () => {
  for (const [key, action] of Object.entries({ g: 'chord', '?': 'shortcuts', n: 'task', f: 'study', r: 'break', d: 'standup' })) {
    assert.equal(workbenchShortcut({ key }), action);
    assert.equal(workbenchShortcut({ key, altKey: true }), null);
    assert.equal(workbenchShortcut({ key, ctrlKey: true }), null);
  }
  assert.equal(workbenchShortcut({ key: 'T' }, null, true), 'todo');
  assert.equal(workbenchShortcut({ key: 'w' }, null, true), 'weather');
  assert.equal(workbenchShortcut({ key: 'w' }), null);
  assert.equal(workbenchShortcut({ key: 'Tab' }, 'task'), null);
});

test('G routes to role pages without stealing editor keys or Ctrl+K', () => {
  for (const [key, page] of Object.entries({ p: 'projects', b: 'bookmarks', k: 'notes', u: 'toolbox' })) {
    assert.equal(workbenchShortcut({ key: key.toUpperCase() }, null, true), page);
    assert.equal(workbenchShortcut({ key }), null);
    assert.equal(workbenchShortcut({ key }, 'drawer', true), null);
    assert.equal(workbenchShortcut({ key, target: { tagName: 'TEXTAREA' } }, null, true), null);
    assert.equal(workbenchShortcut({ key, isComposing: true }, null, true), null);
  }
  assert.equal(workbenchShortcut(ctrlK, null, true), 'command');
});
