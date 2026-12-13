import { looksLikeAssistantRequest } from './agent.js';
import { parseCommand, parseCommandList, parseCommandSegments, resolveLocalShortcut } from './command.js';

// Only a whole-input shortcut may override a command. In particular, “打开提醒” also
// looks like a task to parseCommand. Questions and search misses never imply a write.
export function resolveQuickActions(raw, now = new Date()) {
  const text = String(raw || '').trim();
  const result = { shortcut: null, intents: [], needLLM: false };
  if (!text || text.startsWith('/')) return result;
  result.shortcut = resolveLocalShortcut(text);
  if (result.shortcut) return result;
  result.needLLM = looksLikeAssistantRequest(text);
  if (result.needLLM) return result;
  result.intents = parseCommandList(text, now);
  if (!result.intents.length) {
    const single = parseCommand(text, now);
    if (single) result.intents.push(single);
  }
  return result;
}

// A local fallback tray can add a summary or use a different split from the main parser.
// Never guess which words produced an action, or offer text that reparses as another action.
function sameActions(left, right) {
  return left.length === right.length && left.every(({ kind, payload }, index) =>
    kind === right[index].kind && JSON.stringify(payload) === JSON.stringify(right[index].payload));
}

// Called only by explicit confirmation handlers. Keep the original failed actions (including
// AI metadata), in order and by occurrence: two equal amounts can be two different entries.
export function runQuickActions(intents, execute, text = '', now = new Date(), onlyIndex = null) {
  const indices = [];
  const errors = new Set();
  const reportFailure = reason => errors.add(reason);
  intents.forEach((action, i) => {
    if ((onlyIndex !== null && i !== onlyIndex) || !execute(action, reportFailure)) indices.push(i);
  });
  const failed = indices.map(i => intents[i]);
  const completed = intents.length - failed.length;
  let retryText = null;
  if (text && failed.length) {
    if (!completed) retryText = text;
    else {
      const segments = parseCommandSegments(text, now);
      if (sameActions(segments.map(segment => segment.intent), intents)) {
        const draft = indices.map(i => segments[i].source).join('；');
        if (sameActions(resolveQuickActions(draft, now).intents, failed)) retryText = draft;
      }
    }
  }
  const message = failed.length
    ? `已执行 ${completed}/${intents.length} 项，${failed.length} 项未写入。${[...errors].join('；') || '请检查失败项后重试。'}`
    : `已执行 ${completed} 项操作`;
  return { completed, failed, retryText, message };
}
