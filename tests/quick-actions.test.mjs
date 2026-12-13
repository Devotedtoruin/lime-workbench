import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveQuickActions, runQuickActions } from '../js/quick-actions.js';

const now = new Date(2026, 9, 12, 10);

test('resolving never turns a request, help or a search term into a write', () => {
  for (const text of ['请帮我总结今天待办', '帮我分析午饭28元；喝水300ml']) {
    assert.deepEqual(resolveQuickActions(text, now), { shortcut: null, intents: [], needLLM: true });
  }
  for (const text of ['/help', '/todo', '需求说明']) {
    assert.deepEqual(resolveQuickActions(text, now), { shortcut: null, intents: [], needLLM: false });
  }
  assert.equal(resolveQuickActions('打开跑步5公里', now).shortcut.kind, 'prefill');
  assert.equal(resolveQuickActions('待办 打开会议资料', now).intents[0].kind, 'todo');
});

test('only the original failed slices stay editable, including implicit command boundaries', () => {
  for (const text of ['午饭28元喝水6000ml', '午饭28元 然后 喝水6000ml', '午饭28元，另外喝水6000ml']) {
    const { intents } = resolveQuickActions(text, now);
    const result = runQuickActions(intents, item => item.kind === 'ledger', text, now);
    assert.equal(result.completed, 1, text);
    assert.equal(result.retryText, '喝水6000ml', text);
    assert.deepEqual(result.failed, [intents[1]]);
  }
});

test('retries preserve order, identity and distinct occurrences rather than deduplicating by value', () => {
  const text = '午饭28元；喝水6000ml；午饭28元；明天开会';
  const { intents } = resolveQuickActions(text, now);
  const result = runQuickActions(intents, item => item === intents[0] || item === intents[3], text, now);
  assert.equal(result.retryText, '喝水6000ml；午饭28元');
  assert.equal(result.failed[0], intents[1]);
  assert.equal(result.failed[1], intents[2]);
  const retry = runQuickActions(result.failed, () => false, result.retryText, now);
  assert.equal(retry.retryText, result.retryText);
  assert.equal(retry.completed, 0);
});

test('a mismatched or non-replayable source is not offered for editing', () => {
  const text = '午饭28元；喝水6000ml';
  const { intents } = resolveQuickActions(text, now);
  const execute = item => item.kind === 'ledger';
  for (const source of ['', '午饭28元；喝水300ml', '帮我总结今天']) {
    const result = runQuickActions(intents, execute, source, now);
    assert.equal(result.retryText, null);
    assert.deepEqual(result.failed, [intents[1]]);
  }
});
