<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { asset } from '../lib/assets.js';
import { PAGE_LABELS, SPORTS, useWorkbench } from '../composables/useWorkbench.js';
import { preview as previewCommand } from '../../js/command.js';
import { resolveQuickActions, runQuickActions } from '../../js/quick-actions.js';
import { SYNTAX_CATEGORIES, matchSlashHelp } from '../lib/syntax-help.js';
import { parseOmniboxWithAI } from '../lib/ai-assist.js';
import { useAIRequest } from '../lib/ai-request.js';
import HomeRolePicker from '../components/home/HomeRolePicker.vue';
import HomeDashboard from '../components/home/HomeDashboard.vue';

const emit = defineEmits(['open-command', 'new-task']);
const wb = useWorkbench();
const shift = wb.offWorkStatus;
const role = wb.currentRole;
const roleTrigger = ref(null);
const roleSwitcherOpen = ref(false);
const rolePicker = ref(null);
const heroNow = computed(() => wb.nowDate.value.toLocaleTimeString('zh-CN', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}));

function chooseRole() {
  if (roleSwitcherOpen.value) rolePicker.value?.focusSelection();
  else roleSwitcherOpen.value = true;
}

function closeRolePicker() {
  roleSwitcherOpen.value = false;
  nextTick(() => roleTrigger.value?.focus());
}

/* ---------------- 全能一句话快记 & /help 语法面板 (Omnibox) ---------------- */
const quickText = ref('');
const quickInput = ref(null);
const quickForceTodo = ref(false);
const manualHelpOpen = ref(false);
const parseRequest = useAIRequest(quickText, manualHelpOpen, wb.replacementRevision);
const aiParsing = parseRequest.busy;
const aiParsedResult = ref(null);
watch(parseRequest.revision, () => { aiParsedResult.value = null; }, { flush: 'sync' });

watch(quickText, val => {
  quickForceTodo.value = false;
  if (val.trim() && !val.trim().startsWith('/')) {
    manualHelpOpen.value = false;
  }
}, { flush: 'sync' });

const slashMatch = computed(() => matchSlashHelp(quickText.value));
const showHelpPanel = computed(() => Boolean(slashMatch.value || manualHelpOpen.value));
const helpCategories = computed(() => slashMatch.value?.categories || SYNTAX_CATEGORIES);

function toggleHelpPanel() {
  if (slashMatch.value) {
    quickText.value = '';
    manualHelpOpen.value = false;
  } else {
    manualHelpOpen.value = !manualHelpOpen.value;
  }
  nextTick(() => quickInput.value?.focus());
}

function fillQuickExample(exampleText) {
  quickText.value = exampleText;
  manualHelpOpen.value = false;
  nextTick(() => quickInput.value?.focus());
}

function describeShortcut(sc) {
  if (!sc) return '';
  const pageName = PAGE_LABELS[sc.page] || sc.page;
  if (sc.kind === 'navigate') return `前往「${pageName}」页面`;
  if (sc.kind === 'prefill') {
    if (sc.page === 'sport') {
      const spLabel = SPORTS.find(s => s.id === sc.payload?.type)?.label || '运动';
      return sc.payload?.distance
        ? `带入 ${spLabel} ${sc.payload.distance} 公里至运动页`
        : `前往运动页并选择「${spLabel}」`;
    }
    if (sc.page === 'habits' && sc.payload?.field === 'water') return '前往生活习惯页填写饮水量';
    if (sc.page === 'todo') return `带入「${sc.payload?.text || '任务'}」至待办页`;
    return `前往「${pageName}」并预填`;
  }
  return '执行快捷动作';
}

const quickResolution = computed(() => {
  const text = quickText.value.trim();
  if (!text || text.startsWith('/')) return null;
  if (!quickForceTodo.value) {
    const { shortcut, intents, needLLM } = resolveQuickActions(text, wb.nowDate.value);
    if (shortcut) {
      return {
        kind: 'shortcut',
        shortcut,
        badge: '快捷指令',
        summary: describeShortcut(shortcut),
        canForceTodo: true
      };
    }
    if (needLLM) {
      return {
        kind: 'assistant', badge: '助手请求', canForceTodo: true,
        summary: '点击「复合解析」查看建议，或选择仅存为待办。'
      };
    }
    if (intents.length > 1) {
      return {
        kind: 'intent-list',
        intents,
        badge: `组合指令 (${intents.length})`,
        summary: intents.map(previewCommand).join('；'),
        canForceTodo: true
      };
    }
    const [intent] = intents;
    if (intent && intent.kind !== 'todo') {
      return {
        kind: 'intent',
        intent,
        badge: '智能识别',
        summary: previewCommand(intent),
        canForceTodo: true
      };
    }
    if (intent && intent.kind === 'todo') {
      return {
        kind: 'todo-intent',
        intent,
        badge: '待办排期',
        summary: previewCommand(intent),
        canForceTodo: false
      };
    }
  }
  return {
    kind: 'todo',
    badge: '今日待办',
    summary: `新建待办事项「${text}」`,
    canForceTodo: false
  };
});

const canParse = computed(() => quickText.value.trim() && !showHelpPanel.value && !quickForceTodo.value &&
  !aiParsing.value && !aiParsedResult.value && quickResolution.value?.kind !== 'shortcut');
const canSubmit = computed(() => !aiParsing.value && !aiParsedResult.value && !showHelpPanel.value &&
  quickResolution.value?.kind !== 'assistant');

function submitQuick() {
  if (!canSubmit.value) return;
  const text = quickText.value.trim();
  if (!text) { quickInput.value?.focus(); return; }
  if (text.startsWith('/')) {
    manualHelpOpen.value = true;
    return;
  }
  const res = quickResolution.value;
  let handled = false;
  if (res?.kind === 'shortcut') {
    handled = wb.execShortcut(res.shortcut);
  } else if (res?.kind === 'intent-list') {
    const result = runQuickActions(res.intents, wb.execIntent, text, wb.nowDate.value);
    wb.showToast(result.message);
    if (result.failed.length) {
      quickText.value = result.retryText ?? '';
      if (!result.retryText) aiParsedResult.value = { mode: 'local', reply: result.message, actions: result.failed };
      quickInput.value?.focus();
      return;
    }
    handled = true;
  } else if (res?.kind === 'intent' || res?.kind === 'todo-intent') {
    handled = wb.execIntent(res.intent);
  } else {
    handled = Boolean(wb.addTodo(text, { text, date: wb.todayStr.value, time: '' }));
  }
  if (handled) {
    quickText.value = '';
    quickForceTodo.value = false;
    manualHelpOpen.value = false;
    aiParsedResult.value = null;
    requestAnimationFrame(() => quickInput.value?.focus());
  }
}

function dismissQuickPreview(event) {
  if (event.isComposing || event.keyCode === 229) return;
  parseRequest.cancel();
  if (showHelpPanel.value) toggleHelpPanel();
}

async function triggerAiOmnibox() {
  const text = quickText.value.trim();
  if (!canParse.value) return;
  aiParsedResult.value = null;
  manualHelpOpen.value = false;
  const signal = parseRequest.start();
  try {
    const res = await parseOmniboxWithAI(text, wb.state, { signal });
    if (!parseRequest.current(signal)) return;
    if (!res.ok) {
      wb.showToast(res.error || '未能解析该指令');
      return;
    }
    aiParsedResult.value = res;
  } finally {
    parseRequest.finish(signal);
  }
}

function executeAiAction(act, index) {
  if (!parseRequest.sync() || aiParsedResult.value?.actions?.[index] !== act) return;
  runSuggestions(index);
}

function executeAllAiActions() {
  if (parseRequest.sync()) runSuggestions();
}

function runSuggestions(onlyIndex = null) {
  const tray = aiParsedResult.value;
  if (!tray?.actions?.length) return;
  const result = runQuickActions(tray.actions, wb.execIntent, tray.mode === 'local' ? quickText.value : '', wb.nowDate.value, onlyIndex);
  if (onlyIndex === null) wb.showToast(result.message);
  if (!result.completed) {
    if (onlyIndex === null) tray.reply = result.message;
    return;
  }
  // Editing the text invalidates old suggestions synchronously. Never leave a
  // partially executed batch in the input that closing the tray could replay.
  quickText.value = result.retryText ?? '';
  aiParsedResult.value = result.failed.length ? {
    ...tray, actions: result.failed,
    reply: onlyIndex === null ? result.message : `还有 ${result.failed.length} 项待确认`
  } : null;
}
</script>

<template>
  <div class="home page-shell">
    <section class="today panel glass rim" aria-labelledby="today-title">
      <header class="today-heading">
        <h1 id="today-title">{{ wb.greetingText.value }}</h1>
        <div class="day-info">
          <span class="date-label">{{ wb.formattedDate.value }}</span>
          <time class="numeric">{{ heroNow }}</time>
          <span class="shift-status" :title="shift.sub">
            <i :class="{ active: !shift.quiet }" aria-hidden="true"></i>
            {{ shift.kicker }}<b v-if="!shift.isRest">{{ shift.value }}</b>
            <span v-if="!shift.isRest && !shift.quiet" class="shift-progress" role="progressbar" aria-label="班次进度" :aria-valuenow="wb.todayShift.value.percent">
              <i :style="{ width: `${wb.todayShift.value.percent}%` }"></i>
            </span>
          </span>
        </div>
        <button
          ref="roleTrigger" type="button" class="role-trigger-btn" :aria-expanded="roleSwitcherOpen"
          :aria-controls="roleSwitcherOpen ? 'home-role-picker' : undefined" :aria-label="`切换身份，当前为${role.name}`"
          @click="roleSwitcherOpen = !roleSwitcherOpen"
        >
          <img :src="asset(`assets/icons/${role.icon}.svg`)" alt="" />
          <span>{{ role.name }}</span>
          <img class="role-chevron" :src="asset('assets/icons/chevron-down.svg')" alt="" />
        </button>
      </header>
      <HomeRolePicker v-if="roleSwitcherOpen" ref="rolePicker" @close="closeRolePicker" />

      <div class="today-tools">
        <form class="omnibox-bar" @submit.prevent="submitQuick" @keydown.esc="dismissQuickPreview">
          <img class="omnibox-icon" :src="asset('assets/icons/pencil.svg')" alt="" />
          <input
            ref="quickInput" v-model="quickText" class="omnibox-input" type="text" maxlength="500" autocomplete="off"
            aria-label="快速输入：任务、记账、饮水、提醒，或输入 /help 查看语法"
            placeholder="写下待办、支出或提醒…"
          />
          <button
            class="omnibox-help-btn" type="button" :aria-expanded="showHelpPanel" aria-label="快速输入语法帮助 /help"
            title="查看输入示例（/help）" @click="toggleHelpPanel"
          >/help</button>
          <button
            class="omnibox-ai-btn" type="button" :disabled="!canParse"
            title="解析复合长句（如：记录午餐 35 元，并添加明天 14:00 评审会议）" @click="triggerAiOmnibox"
          >
            <img :src="asset('assets/icons/sparkles.svg')" alt="" />{{ aiParsing ? '解析中…' : '复合解析' }}
          </button>
          <button class="btn btn-primary btn-sm omnibox-submit" type="submit" :disabled="!canSubmit">
            {{ quickResolution && quickResolution.kind !== 'todo' && quickResolution.kind !== 'todo-intent' ? '执行' : '录入' }}
          </button>
        </form>
        <div class="quick-actions">
          <div class="focus-pod" :class="{ running: wb.state.focus.running }">
            <button
              class="focus-pod-play focus-play" type="button" :aria-label="wb.state.focus.running ? '暂停专注' : '开始专注'"
              :title="wb.state.focus.running ? '暂停专注' : '开始专注'" @click="wb.toggleFocusTimer()"
            >
              <img :src="asset(`assets/icons/${wb.state.focus.running ? 'pause' : 'play'}.svg`)" alt="" />
            </button>
            <button type="button" class="focus-pod-copy" aria-label="打开专注计时" :title="wb.state.focus.text || '专注计时'" @click="wb.goto('study')">
              <span>专注</span><b class="numeric">{{ wb.focusClockText.value }}</b>
            </button>
          </div>
          <button class="btn btn-ghost btn-sm" type="button" @click="wb.openLedgerDialog()">
            <img :src="asset('assets/icons/wallet.svg')" alt="" />记一笔
          </button>
          <button v-if="!wb.isBlockVisible('tasks')" class="btn btn-ghost btn-sm" type="button" @click="emit('new-task')">
            <img :src="asset('assets/icons/plus.svg')" alt="" />新建任务
          </button>
        </div>
      </div>

      <div v-if="aiParsedResult" class="omnibox-ai-tray" :class="{ 'is-warning': aiParsedResult.llmFailed }" role="region" aria-label="复合指令解析结果">
        <div class="ai-tray-head">
          <div class="ai-tray-title">
            <strong>{{ aiParsedResult.llmFailed ? 'AI 请求失败，已改用本地解析' : aiParsedResult.mode === 'llm' ? 'AI 解析结果' : '本地解析结果' }}</strong>
            <span>{{ aiParsedResult.reply }}</span>
            <button v-if="aiParsedResult.mode === 'local'" type="button" class="btn btn-text btn-xs" @click="wb.openEntity({ page: 'me', kind: 'settings', entityId: 'settings-ai' })">配置接口</button>
          </div>
          <div class="ai-tray-actions">
            <button v-if="aiParsedResult.actions?.length > 1" type="button" class="btn btn-primary btn-xs" @click="executeAllAiActions">
              全部执行 ({{ aiParsedResult.actions.length }})
            </button>
            <button type="button" class="btn btn-ghost btn-xs" @click="aiParsedResult = null">关闭</button>
          </div>
        </div>
        <ul v-if="aiParsedResult.actions?.length" class="ai-tray-list">
          <li v-for="(act, idx) in aiParsedResult.actions" :key="idx">
            <span class="ai-act-kind">{{ act.kind === 'ledger' ? '记账' : act.kind === 'todo' ? '任务' : act.kind === 'note' ? '便签' : '动作' }}</span>
            <span class="ai-act-summary">{{ act.summary || previewCommand(act) }}</span>
            <button type="button" class="btn btn-soft btn-xs" @click="executeAiAction(act, idx)">执行</button>
          </li>
        </ul>
      </div>
      <div v-else-if="showHelpPanel" class="omnibox-help-popover" role="region" aria-label="快捷输入语法说明">
        <div class="help-pop-head">
          <strong>快速输入 · 点击示例填入</strong>
          <button type="button" class="btn btn-ghost btn-sm" @click="toggleHelpPanel">收起</button>
        </div>
        <div class="help-pop-grid">
          <div v-for="cat in helpCategories" :key="cat.id" class="help-pop-card">
            <div class="help-pop-card-head">
              <strong>{{ cat.title }}</strong>
              <code>{{ cat.cmd }}</code>
            </div>
            <p>{{ cat.desc }}</p>
            <div class="help-pop-chips">
              <button v-for="ex in cat.examples" :key="ex.value" type="button" class="help-example-chip" @click="fillQuickExample(ex.value)">
                {{ ex.label }}
              </button>
            </div>
          </div>
        </div>
      </div>
      <div v-else-if="quickResolution" class="omnibox-preview" role="status" aria-live="polite">
        <span class="preview-badge">{{ quickResolution.badge }}</span>
        <strong class="preview-summary">{{ quickResolution.summary }}</strong>
        <button v-if="quickResolution.canForceTodo" type="button" class="preview-switch" @click="quickForceTodo = true">仅存为今日待办</button>
        <button v-else-if="quickForceTodo" type="button" class="preview-switch" @click="quickForceTodo = false">恢复自动识别</button>
      </div>
    </section>
    <HomeDashboard @new-task="emit('new-task', $event)" @choose-role="chooseRole" />
  </div>
</template>

<style scoped>
.home { --home-gap: var(--shell-gap); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--home-gap); }
.today.panel {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s4); padding: var(--s5);
  background-image: linear-gradient(110deg, color-mix(in srgb, var(--brand-pale) 90%, transparent), transparent 78%);
}
.today-heading, .day-info, .shift-status, .role-trigger-btn, .today-tools, .quick-actions,
.focus-pod, .focus-pod-copy, .omnibox-bar, .omnibox-ai-btn { display: flex; align-items: center; }
.today-heading, .today-tools { gap: var(--s4); }
h1 { line-height: 1.3; font-size: var(--text-h1); font-weight: 750; letter-spacing: -.02em; overflow-wrap: anywhere; }
.day-info { flex-wrap: wrap; gap: var(--s1) var(--s3); font-size: var(--text-sm); color: var(--ink-soft); }
.date-label { display: none; }
.shift-status { gap: 6px; font-variant-numeric: tabular-nums; }
.shift-status > i { border-radius: 50%; width: 7px; height: 7px; background: var(--line-strong); }
.shift-status > i.active { background: var(--brand); }
.shift-progress { width: 64px; height: 4px; border-radius: 4px; background: color-mix(in srgb, var(--brand) 18%, transparent); }
.shift-progress i { display: block; height: 100%; border-radius: inherit; background: var(--brand); }
.role-trigger-btn {
  flex: none; gap: var(--s2); margin-left: auto; color: var(--ink-soft); background: var(--surface);
  border-radius: var(--radius-control); border: 1px solid var(--line); font-size: var(--text-sm);
  font-weight: 600; min-height: 34px; padding: 0 var(--s3);
}
.role-trigger-btn img, .omnibox-ai-btn img { width: 15px; height: 15px; opacity: .72; }
.role-trigger-btn:is(:hover, [aria-expanded="true"]) { color: var(--brand-deep); border-color: var(--brand); }
.role-trigger-btn[aria-expanded="true"] .role-chevron { transform: rotate(180deg); }
.omnibox-bar {
  flex: 1; min-width: 0; gap: 6px; padding: 6px 6px 6px var(--s4); border-radius: calc(var(--radius-control) + 4px);
  background: var(--surface); box-shadow: var(--shadow-sm); border: 1px solid color-mix(in srgb, var(--brand) 46%, var(--line-strong));
}
.omnibox-bar:focus-within { border-color: var(--brand); box-shadow: var(--ring); }
.omnibox-icon { width: 17px; height: 17px; opacity: .64; }
.omnibox-input {
  flex: 1; width: 0; min-width: 0; outline: 0; box-shadow: none; border: 0; background: transparent;
  min-height: 38px; font-size: var(--text-body); padding: 0 6px;
}
.omnibox-input::placeholder { color: var(--muted); }
.omnibox-help-btn, .omnibox-ai-btn, .preview-switch {
  border: none; border-radius: 8px; background: none; font-size: var(--text-sm);
  color: var(--ink-soft); min-height: 36px; padding: 0 var(--s2);
}
.omnibox-help-btn { font-family: var(--font-numeric); }
.omnibox-ai-btn { gap: 6px; font-weight: 600; }
.omnibox-help-btn:is(:hover, [aria-expanded="true"]), .omnibox-ai-btn:not(:disabled):hover, .preview-switch:hover {
  color: var(--brand-deep); background: var(--brand-pale);
}
.omnibox-submit { min-height: 38px; padding: 0 var(--s5); font-size: var(--text-body); }
.quick-actions { gap: var(--s2); }
.focus-pod { gap: 6px; }
.focus-pod-play {
  border: 1px solid var(--line); background: var(--surface); color: var(--brand-deep); border-radius: 50%;
  display: grid; place-items: center; width: 36px; height: 36px;
}
.focus-pod-play img { width: 16px; height: 16px; }
.focus-pod-play:hover, .running .focus-pod-play { border-color: var(--brand); background: var(--brand-pale); }
.focus-pod-copy { border: 0; background: none; gap: 6px; padding: 0; min-height: 36px; color: var(--ink-soft); font-size: var(--text-sm); }
.focus-pod-copy:hover, .running .focus-pod-copy { color: var(--brand-deep); }
.focus-pod-copy b { font-size: var(--text-md); }
.quick-actions > .btn { min-height: 36px; }
.omnibox-preview, .omnibox-help-popover, .omnibox-ai-tray { overflow-wrap: anywhere; font-size: var(--text-sm); }
.omnibox-preview, .ai-tray-head, .ai-tray-title, .ai-tray-actions, .help-pop-head,
.help-pop-card-head, .help-pop-chips { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2); }
.preview-badge, .preview-switch, .ai-act-kind, code { color: var(--brand-deep); font-weight: 650; }
.preview-summary { flex: 1 1 160px; font-weight: 500; }
.omnibox-ai-tray, .omnibox-help-popover {
  padding: var(--s3); background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-control);
}
.omnibox-ai-tray.is-warning { border-color: var(--amber); }
.ai-tray-list { margin: var(--s2) 0 0; padding: 0; }
.ai-tray-list li { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; padding-block: 6px; gap: var(--s3); border-top: 1px solid var(--line); }
.ai-tray-head, .help-pop-head, .help-pop-card-head { justify-content: space-between; }
.help-pop-grid { margin-top: var(--s2); display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 256px), 1fr)); gap: var(--s3); }
.help-pop-card { padding: var(--s3); border-radius: var(--radius-control); background: var(--surface-soft); }
.help-pop-card p { color: var(--muted); margin: var(--s2) 0; font-size: var(--text-meta); }
.help-example-chip { text-align: left; background: var(--surface); border: 1px solid var(--line); padding: 6px 10px; border-radius: 8px; }
.help-example-chip:hover { border-color: var(--brand); }
@media (max-width: 860px) {
  .date-label { display: inline; }
  .home { --home-gap: var(--s3); }
}
@container workbench (max-width: 860px) {
  .today.panel { gap: var(--s3); padding: var(--s4); }
  .today-tools { flex-direction: column; align-items: stretch; gap: var(--s2); }
  .quick-actions { flex-wrap: wrap; }
  .focus-pod { margin-right: auto; }
  .shift-progress { display: none; }
}
@container workbench (max-width: 610px) {
  .today-heading { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; }
  h1 { font-size: calc(var(--text-lg) + 4px); }
  .day-info { grid-area: 2 / 1 / 3 / -1; gap: var(--s1) var(--s2); font-size: var(--text-meta); }
  .role-trigger-btn { gap: 6px; min-height: 38px; padding: 0 var(--s2); }
  .omnibox-bar { display: grid; grid-template-columns: auto auto minmax(0, 1fr); gap: var(--s1); padding: 6px; }
  .omnibox-icon { display: none; }
  .omnibox-input { grid-column: 1 / -1; width: 100%; padding: 0 var(--s2); min-height: 42px; }
  .omnibox-submit { justify-self: end; min-width: min(80px, 100%); min-height: 40px; padding: 0 var(--s2); }
  .omnibox-help-btn, .omnibox-ai-btn, .focus-pod-play, .quick-actions > .btn { min-height: 40px; }
  .focus-pod-play { width: 40px; }
  .today.panel { padding-bottom: var(--s3); }
  .help-pop-card { padding: var(--s2); }
}
@container workbench (max-width: 340px) {
  .today.panel { padding: var(--s3); }
  .day-info time { display: none; }
  .omnibox-ai-btn img { display: none; }
  .omnibox-help-btn, .omnibox-ai-btn { padding: 0 6px; }
  .role-trigger-btn img:first-child { display: none; }
}
</style>
