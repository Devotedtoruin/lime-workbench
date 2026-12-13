<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { asset } from '../lib/assets.js';
import { useAIRequest } from '../lib/ai-request.js';
import { useWorkbench, PAGE_LABELS } from '../composables/useWorkbench.js';
import {
  understand, askLLM, normalizeAction, isLLMReady, resolveAgentEndpoint,
  loadAgentSession, saveAgentSession, clearAgentSession, AGENT_SESSION_LIMIT
} from '../../js/agent.js';
import { preview } from '../../js/command.js';
import { resolveQuickActions, runQuickActions } from '../../js/quick-actions.js';
import { searchAll, KIND_LABELS } from '../../js/search.js';
import { matchSlashHelp } from '../lib/syntax-help.js';

const props = defineProps({ open: Boolean });
const emit = defineEmits(['update:open', 'new-task']);
const wb = useWorkbench();

const input = ref('');
const inputEl = ref(null);
const bodyEl = ref(null);
const intents = ref([]);
// Local shortcuts (bare "跑步" / "打开日历") only navigate or prefill; they never write a record.
const shortcut = ref(null);
const hasPreview = computed(() => Boolean(intents.value.length || shortcut.value));
const retrying = ref(false);
const session = ref(loadAgentSession() || newSession());
const sessionCount = computed(() => session.value.messages.filter(message => message.role === 'user').length);
const reply = ref('');
const needLLM = ref(false);
const includeSummary = ref(false);
const request = useAIRequest(input, includeSummary, () => props.open);
const sending = request.busy;

function newSession() {
  const id = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`).slice(0, 8);
  return { id, messages: [] };
}
function resetSession() {
  clearAgentSession();
}
watch(wb.replacementRevision, resetSession, { flush: 'sync' });
watch(request.config, () => {
  session.value = newSession();
  clearInput();
  includeSummary.value = false;
}, { flush: 'sync' });
const suggestions = ['/help', '明天 15:00 提交周报', '午餐 32 元', '骑行 30 分钟', '开始专注 45 分钟', '便签：版本发布清单'];

const llmReady = computed(() => isLLMReady(request.config.value));
const slashHelp = computed(() => matchSlashHelp(input.value));
const canSendAI = computed(() => props.open && needLLM.value && llmReady.value && !slashHelp.value && !hasPreview.value);

function applyExample(val) {
  input.value = val;
  nextTick(() => inputEl.value?.focus());
}

/** resolveLocalShortcut 产出的形状是 { kind: 'prefill' | 'navigate', page, payload }。 */
function describeShortcut(sc) {
  if (!sc) return '';
  const page = PAGE_LABELS[sc.page] || sc.page;
  if (sc.kind !== 'prefill') return `前往「${page}」页面`;
  const payload = sc.payload || {};
  if (sc.page === 'sport') return `打开运动并预填${payload.distance ? ` ${payload.distance} 公里` : '运动项目'} · 仍需补全时长`;
  if (sc.page === 'habits' && payload.field === 'water') return `前往「${page}」填写饮水量`;
  if (sc.page === 'todo') return `打开待办并预填「${payload.text}」`;
  return `打开${page}并预填表单`;
}

const results = computed(() => {
  if (slashHelp.value) return [];
  return searchAll(input.value, wb.state, {
    today: wb.todayStr.value,
    projects: wb.projectsList.value
  });
});
// Search results can change while typing (e.g. storage sync from another tab). Keep the
// selected identity even when missing: Enter must not silently become a write or an AI send.
const selectedId = ref(null);
const showResults = computed(() => results.value.length > 0);
const activeIndex = computed(() => results.value.findIndex(item => item.id === selectedId.value));
const activeResult = computed(() => results.value[activeIndex.value]);
const selectionLost = computed(() => selectedId.value !== null && !activeResult.value);
const confirmLabel = computed(() => retrying.value ? '仅重试失败项' : shortcut.value ? '前往页面'
  : intents.value.length > 1 ? '确认全部' : '确认执行');
const enterHint = computed(() => selectionLost.value ? '' : activeResult.value ? '打开结果' : hasPreview.value ? confirmLabel.value
  : canSendAI.value && !sending.value ? '发送给 AI' : '');

watch(results, rows => {
  if (!hasPreview.value && selectedId.value === null) selectedId.value = rows[0]?.id ?? null;
}, { flush: 'sync' });

function moveActive(delta) {
  if (!showResults.value) return;
  const first = hasPreview.value ? -1 : 0;
  const count = results.value.length - first;
  const next = selectionLost.value
    ? (delta > 0 ? 0 : results.value.length - 1)
    : first + (activeIndex.value - first + delta + count) % count;
  selectedId.value = results.value[next]?.id ?? null;
  nextTick(() => bodyEl.value?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }));
}

function openResult(item) {
  wb.openEntity(item);
  close();
}

watch(() => props.open, async open => {
  clearInput();
  if (open) {
    request.sync();
    await nextTick();
    inputEl.value?.focus();
  }
}, { flush: 'sync' });

function clearPreview() {
  selectedId.value = null;
  intents.value = [];
  shortcut.value = null;
  reply.value = '';
  needLLM.value = false;
  retrying.value = false;
}

function clearInput() {
  // A retry queue can have no editable source, e.g. model-generated actions.
  if (!input.value) clearPreview();
  else input.value = '';
}

watch(input, value => {
  clearPreview();
  if (bodyEl.value) bodyEl.value.scrollTop = 0;
  const text = value.trim();
  // `/help` 由语法速查面板独占，不做命令解析也不进检索。
  if (!text || text.startsWith('/')) return;
  const local = resolveQuickActions(text, wb.nowDate.value);
  shortcut.value = local.shortcut;
  intents.value = local.intents;
  needLLM.value = local.needLLM;
  if (hasPreview.value) return;
  selectedId.value = results.value[0]?.id ?? null;
  if (needLLM.value) return;
  // Preserve local questions (brief, budget, etc.) and the optional AI fallback.
  const result = understand(text, wb.state, wb.nowDate.value);
  reply.value = result.reply || '';
  needLLM.value = Boolean(result.needLLM);
}, { flush: 'sync' });

function close() {
  clearInput();
  emit('update:open', false);
}

function execute() {
  if (!props.open || sending.value || !hasPreview.value || slashHelp.value || !request.sync()) return;
  if (shortcut.value) {
    if (wb.execShortcut(shortcut.value)) close();
    return;
  }
  const fromAI = needLLM.value;
  const result = runQuickActions(intents.value, wb.execIntent, fromAI ? '' : input.value, wb.nowDate.value);
  if (!result.failed.length) { close(); return; }
  // Editing must not resurrect successful commands. The input watcher is synchronous:
  // restore the exact failed queue *after* removing completed segments from the field.
  if (result.completed) input.value = result.retryText ?? '';
  shortcut.value = null;
  intents.value = result.failed;
  needLLM.value = fromAI;
  retrying.value = true;
  reply.value = result.message;
  selectedId.value = null;
}

async function sendAI() {
  if (!canSendAI.value || sending.value || !request.sync()) return;
  const signal = request.start();
  const question = input.value.trim();
  const history = session.value.messages.slice(-8);
  try {
    const res = await askLLM(question, request.config.value, includeSummary.value ? wb.state : null, { history, signal });
    if (!request.current(signal)) return;
    if (!res || res.error) {
      reply.value = res?.reply || 'AI 请求失败，请检查接口配置与网络连接';
      return;
    }
    const actions = (Array.isArray(res.actions) ? res.actions : []).map(normalizeAction).filter(Boolean);
    const answer = res.reply?.trim() || (actions.length ? `已生成 ${actions.length} 项建议操作，请确认后执行` : 'AI 没有返回有效内容');
    reply.value = answer;
    intents.value = actions;
    session.value.messages.push({ role: 'user', content: question }, { role: 'assistant', content: answer });
    session.value.messages = session.value.messages.slice(-AGENT_SESSION_LIMIT);
    saveAgentSession(session.value);
  } catch (error) {
    if (request.current(signal)) reply.value = error?.message || '请求未完成，请检查网络连接或接口配置';
  } finally {
    request.finish(signal);
  }
}

const endpointOrigin = computed(() => {
  try { return new URL(resolveAgentEndpoint(request.config.value)).origin; } catch { return ''; }
});

function onKeydown(event) {
  if (!props.open || event.isComposing || event.keyCode === 229 || slashHelp.value) return;
  if (showResults.value && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    moveActive(event.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    if (event.repeat || sending.value || selectionLost.value) return;
    if (activeResult.value) openResult(activeResult.value);
    else if (hasPreview.value) execute();
    else if (canSendAI.value) sendAI();
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="overlay command-overlay" @click.self="close">
      <section class="command glass rim" role="dialog" aria-modal="true" aria-label="全局命令与检索">
        <div class="command-row">
          <img :src="asset('assets/icons/search.svg')" alt="" />
          <input
            ref="inputEl"
            v-model="input"
            maxlength="300"
            autocomplete="off"
            :placeholder="retrying ? '输入新内容替换失败项' : '输入命令或搜索记录'"
            aria-label="输入命令或搜索"
            aria-describedby="command-keys"
            role="combobox"
            aria-autocomplete="list"
            :aria-expanded="showResults"
            :aria-controls="showResults ? 'command-results' : undefined"
            :aria-activedescendant="activeResult ? `command-result-${activeIndex}` : undefined"
            @keydown="onKeydown"
          />
          <button
            class="btn btn-soft btn-sm cmd-help-btn"
            type="button"
            @click="applyExample(slashHelp ? '' : '/help')"
          >
            {{ slashHelp ? '收起语法' : '/help 语法' }}
          </button>
          <button class="btn-icon" type="button" aria-label="关闭" @click="close">
            <img :src="asset('assets/icons/x.svg')" alt="" />
          </button>
        </div>

        <div ref="bodyEl" class="command-body">
          <!-- /help 交互式语法速查面板 -->
          <div v-if="slashHelp" class="slash-help-panel">
            <div class="slash-help-head">
              <strong>自然语言快记与分类语法速查</strong>
              <span>点击任意示例可直接填入输入框</span>
            </div>
            <div class="slash-help-grid">
              <article v-for="cat in slashHelp.categories" :key="cat.id" class="slash-cat">
                <div class="slash-cat-top">
                  <strong>{{ cat.title }}</strong>
                  <code>{{ cat.cmd }}</code>
                </div>
                <p>{{ cat.desc }}</p>
                <div class="slash-examples">
                  <button
                    v-for="ex in cat.examples"
                    :key="ex.value"
                    type="button"
                    class="slash-chip"
                    @click="applyExample(ex.value)"
                  >
                    {{ ex.label }}
                  </button>
                </div>
              </article>
            </div>
          </div>

          <div v-else-if="!input.trim() && !hasPreview" class="command-hint">
            <p class="hint-title">快速录入指令或全局检索（输入 <code>/help</code> 查看完整语法）</p>
            <div class="suggest">
              <button v-for="s in suggestions" :key="s" type="button" @click="applyExample(s)">{{ s }}</button>
            </div>
            <p class="hint-foot">本地优先解析 · 支持任务、收支、专注、饮水、运动与便签检索</p>
          </div>

          <div v-else-if="hasPreview" class="command-preview" :class="{ 'is-active': selectedId === null && showResults }">
            <span class="icon-tile tile-soft"><img :src="asset('assets/icons/sparkles.svg')" alt="" /></span>
            <div class="preview-copy">
              <p v-if="retrying" class="retry-status" role="alert">{{ reply }}</p>
              <strong v-if="shortcut">{{ describeShortcut(shortcut) }}</strong>
              <strong v-else-if="intents.length === 1">{{ preview(intents[0]) }}</strong>
              <ol v-else class="preview-list">
                <li v-for="(item, i) in intents" :key="i">{{ i + 1 }}. {{ preview(item) }}</li>
              </ol>
              <small v-if="shortcut">仅跳转或预填，不写入记录</small>
              <small v-else-if="needLLM">AI 建议 · 确认后执行 {{ intents.length }} 项</small>
              <small v-else-if="retrying && input.trim()">可直接修改输入框中的失败项</small>
              <small v-else>本地解析 · 确认后执行 {{ intents.length }} 项</small>
            </div>
            <div class="preview-actions">
              <button class="btn btn-soft btn-sm" type="button" @click="close">取消</button>
              <button class="btn btn-primary btn-sm" type="button" @click="execute">
                <img :src="asset('assets/icons/check.svg')" alt="" />{{ confirmLabel }}
              </button>
            </div>
          </div>

          <!-- A preview is the default. Picking a result explicitly never confirms the preview. -->
          <div v-if="showResults" id="command-results" class="command-results" role="listbox" aria-label="搜索结果" :class="{ 'has-preview': hasPreview }">
            <span class="results-heading" role="presentation">搜索结果 · {{ results.length }}</span>
            <button
              v-for="(item, i) in results"
              :key="item.id"
              :id="`command-result-${i}`"
              role="option"
              :aria-selected="i === activeIndex"
              tabindex="-1"
              type="button"
              class="result-row"
              :class="{ 'is-active': i === activeIndex }"
              @click="openResult(item)"
            >
              <span class="result-kind">{{ KIND_LABELS[item.kind] }}</span>
              <span class="result-copy">
                <strong>{{ item.title }}</strong>
                <small>{{ item.meta }}</small>
              </span>
              <img :src="asset('assets/icons/arrow-up-right.svg')" alt="" />
            </button>
          </div>

          <div v-else-if="canSendAI" class="command-ai">
            <p class="ai-copy">
              未匹配本地解析规则。确认后可将文本发送至已配置的外部服务 <strong>{{ endpointOrigin }}</strong> 进行解析。
            </p>
            <label class="ai-summary">
              <input v-model="includeSummary" type="checkbox" class="checkbox" />
              附带当日工作台概览上下文
            </label>
            <div class="preview-actions">
              <button class="btn btn-soft btn-sm" type="button" @click="close">取消</button>
              <button class="btn btn-primary btn-sm" type="button" :disabled="sending" @click="sendAI">
                {{ sending ? '请求处理中…' : '发送解析请求' }}
              </button>
            </div>
          </div>

          <div v-else-if="input.trim() && !slashHelp && !hasPreview && !reply" class="command-message">
            <p>没有匹配的命令或记录。输入 /help 查看语法。</p>
          </div>

          <div v-if="reply && !retrying" class="command-message" role="status"><p>{{ reply }}</p></div>
        </div>

        <div class="command-foot">
          <span id="command-keys" class="command-keys">
            <span v-if="selectionLost" role="status">所选结果已失效，请重新选择或修改输入</span>
            <span v-if="enterHint"><kbd>↵</kbd> {{ enterHint }}</span>
            <span v-if="showResults"><kbd>↑↓</kbd> 选择结果</span>
            <span><kbd>Esc</kbd> 关闭</span>
          </span>
          <span v-if="llmReady || sessionCount" class="command-session">
            AI 会话 #{{ session.id }} · {{ sessionCount }} 轮
            <button v-if="sessionCount || sending" type="button" class="session-reset" @click="resetSession">新会话</button>
          </span>
          <span v-else class="command-session">本地语义与检索就绪</span>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.command-overlay {
  grid-template-columns: minmax(0, 1fr); align-items: start;
  padding-top: min(12vh, 120px);
}
.command {
  width: min(680px, 100%); border-radius: var(--radius-card);
  max-height: calc(88dvh - 20px); min-width: 0;
  display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr) auto;
  box-shadow: var(--shadow-lg), inset 0 1px 0 var(--glass-rim);
  overflow: hidden; animation: modal-in var(--motion-base) var(--ease-spring);
}
.command-row { display: flex; align-items: center; gap: 10px; padding: 12px 12px 12px 18px; border-bottom: 1px solid var(--line); }
.command-row > img { width: 18px; height: 18px; opacity: .55; flex: 0 0 18px; }
.command-row input { flex: 1; min-width: 0; border: 0; background: transparent; font-size: var(--text-md); outline: none; border-radius: 6px; }
.command-row:focus-within { border-color: var(--brand); }
.command-row input:focus-visible { outline: none; box-shadow: none; }
.cmd-help-btn { min-height: 30px; padding: 0 10px; font-size: var(--text-meta); }

.command-body {
  padding: 16px 18px; max-height: 540px; overflow-y: auto; overscroll-behavior: contain;
  overflow-wrap: anywhere; scroll-padding-block: 8px;
}
.command-hint .hint-title { font-size: var(--text-sm); font-weight: 650; color: var(--ink-soft); margin-bottom: 10px; }
.command-hint .hint-title code { padding: 1px 6px; border-radius: 5px; background: var(--surface-soft); border: 1px solid var(--line); font-family: var(--font-numeric); font-size: var(--text-meta); color: var(--brand-deep); }
.suggest { display: flex; flex-wrap: wrap; gap: 8px; }
.suggest button {
  border: 1px solid var(--line); border-radius: 9px;
  background: var(--surface-soft); color: var(--ink-soft);
  min-height: 32px; padding: 0 12px; font-size: var(--text-sm); font-weight: 550;
  transition: border-color var(--motion-fast), color var(--motion-fast), background-color var(--motion-fast), transform var(--motion-fast);
}
.suggest button:hover { border-color: var(--brand); color: var(--brand-deep); background: var(--brand-pale); transform: translateY(-1px); }
.hint-foot { margin-top: 14px; font-size: var(--text-meta); color: var(--muted); }

/* /help 语法面板 */
.slash-help-panel { display: flex; flex-direction: column; gap: 12px; }
.slash-help-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.slash-help-head strong { font-size: var(--text-body); font-weight: 700; color: var(--ink); }
.slash-help-head span { font-size: var(--text-meta); color: var(--muted); }
.slash-help-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.slash-cat {
  padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px;
  background: color-mix(in srgb, var(--surface-soft) 78%, transparent);
  display: flex; flex-direction: column; gap: 6px;
}
.slash-cat:last-child:nth-child(odd) { grid-column: 1 / -1; }
.slash-cat-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.slash-cat-top strong { font-size: var(--text-sm); font-weight: 700; color: var(--ink); }
.slash-cat-top code {
  padding: 1px 6px; border-radius: 5px; background: var(--surface);
  border: 1px solid var(--line); font-family: var(--font-numeric); font-size: 11px; color: var(--brand-deep);
}
.slash-cat p { font-size: var(--text-2xs); color: var(--muted); line-height: 1.45; }
.slash-examples { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
.slash-chip {
  padding: 4px 9px; border-radius: 7px; border: 1px solid var(--line);
  background: var(--surface); color: var(--ink-soft);
  font-size: var(--text-2xs); font-weight: 550; text-align: left;
  transition: border-color var(--motion-fast), background-color var(--motion-fast), color var(--motion-fast);
}
.slash-chip:hover { border-color: var(--brand); background: var(--brand-pale); color: var(--brand-deep); }

.command-preview { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.command-preview.is-active { outline: 2px solid var(--brand); outline-offset: 6px; border-radius: 8px; }
.preview-copy { display: flex; flex-direction: column; gap: 4px; flex: 1 1 180px; min-width: 0; }
.preview-copy strong { font-size: var(--text-body); font-weight: 650; }
.preview-copy small { font-size: var(--text-meta); color: var(--muted); }
.retry-status { font-weight: 600; color: var(--coral); font-size: var(--text-sm); }
.preview-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 5px; font-size: var(--text-body); line-height: 1.55; }
.preview-list li { overflow-wrap: anywhere; }
.preview-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.command-ai { display: flex; flex-direction: column; gap: 12px; }
.ai-copy { font-size: var(--text-body); color: var(--ink-soft); line-height: 1.65; }
.ai-summary { display: flex; align-items: center; gap: 8px; font-size: var(--text-sm); color: var(--muted); }
.command-message { font-size: var(--text-body); color: var(--ink-soft); line-height: 1.7; white-space: pre-wrap; }
.command-message:not(:first-child) { margin-top: 10px; }

.command-results { display: flex; flex-direction: column; gap: 2px; }
.command-results.has-preview { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
.results-heading { font-size: var(--text-meta); color: var(--muted); margin-bottom: 4px; }
.result-row {
  display: flex; align-items: center; gap: 10px;
  width: 100%; padding: 9px 10px; text-align: left;
  border: 1px solid transparent; border-radius: 9px;
  background: transparent; color: var(--ink);
  transition: background-color var(--motion-fast), border-color var(--motion-fast);
}
.result-row:hover { background: var(--surface-soft); }
.result-row.is-active { background: var(--brand-pale); border-color: color-mix(in srgb, var(--brand) 40%, transparent); }
.result-kind {
  flex: 0 0 auto; min-width: 38px; padding: 2px 6px; text-align: center;
  border-radius: 5px; background: var(--surface-soft); border: 1px solid var(--line);
  font-size: var(--text-2xs); font-weight: 650; color: var(--muted);
}
.result-row.is-active .result-kind { background: var(--surface); color: var(--brand-deep); border-color: color-mix(in srgb, var(--brand) 24%, var(--line)); }
.result-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.result-copy strong { font-size: var(--text-body); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.result-copy small { font-size: var(--text-2xs); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.result-row > img { width: 14px; height: 14px; opacity: 0; flex: 0 0 14px; }
.result-row.is-active > img, .result-row:hover > img { opacity: .6; }
.command-foot {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px;
  padding: 10px 18px; border-top: 1px solid var(--line);
  font-size: var(--text-meta); color: var(--muted);
}
.command-keys, .command-session { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 4px 9px; }
.command-keys > span:not([role="status"]) { white-space: nowrap; }
.command-keys kbd { padding: 1px 4px; border: 1px solid var(--line); border-radius: 4px; color: var(--ink-soft); }
.session-reset { border: 0; background: transparent; color: var(--brand-deep); padding: 0; font-size: inherit; text-decoration: underline; }
@media (max-width: 640px) {
  .command-overlay { padding: max(10px, env(safe-area-inset-top)) 10px max(10px, env(safe-area-inset-bottom)); }
  .command { max-height: calc(100dvh - max(10px, env(safe-area-inset-top)) - max(10px, env(safe-area-inset-bottom))); }
  .command-row { gap: 6px; padding: 8px 8px 8px 12px; }
  .command-row input { font-size: 16px; }
  .command-row > img, .command-preview > .icon-tile { display: none; }
  .cmd-help-btn { padding: 0 8px; min-height: 36px; }
  .command-body { max-height: none; padding: 12px; }
  .slash-help-grid { grid-template-columns: minmax(0, 1fr); }
  .slash-cat { padding: 10px; }
  .command-preview { gap: 10px; }
  .preview-copy, .preview-actions { flex-basis: 100%; }
  .preview-actions { justify-content: end; }
  .preview-actions .btn { min-height: 38px; }
  .preview-actions .btn-primary { flex: 1; }
  .result-row { padding: 8px 6px; gap: 7px; }
  .result-copy strong, .result-row.is-active .result-copy small {
    white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
  }
  .result-row > img { opacity: .5; }
  .command-foot { padding: 8px 12px; }
}
</style>
