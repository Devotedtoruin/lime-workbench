const routes = {
  t: 'todo', p: 'projects', b: 'bookmarks', k: 'notes', u: 'toolbox', l: 'ledger',
  h: 'home', d: 'standup', c: 'calendar', s: 'study', w: 'weather', m: 'me'
};
const shortcuts = { g: 'chord', '?': 'shortcuts', n: 'task', f: 'study', r: 'break', d: 'standup' };

// A null result leaves the event to the control/browser, including IME candidate selection.
export function workbenchShortcut(event, layer = null, chord = false) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return null;
  if (event.key === 'Escape') {
    if (layer) return 'dismiss';
    return chord ? 'cancel-chord' : null;
  }

  const key = String(event.key || '').toLowerCase();
  const mod = event.ctrlKey || event.metaKey;
  const toggle = mod && key === 'k' && !event.altKey && !event.shiftKey;
  if (layer) return layer === 'command' && toggle ? 'command' : null;
  const target = event.target;
  if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName) ||
      target?.closest?.('[role="textbox"]')) return null;
  if (toggle) return 'command';
  if (mod || event.altKey) return null;
  if (chord && Object.hasOwn(routes, key)) return routes[key];
  return Object.hasOwn(shortcuts, key) ? shortcuts[key] : null;
}
