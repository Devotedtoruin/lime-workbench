// agent.js — 本地办公助理与可选 AI 接口
//
// 自然语言解析只提出操作；写入记录与启动计时均由用户确认。
// 两层能力：
//   1) 本地规则引擎（离线、零成本、永远可用）—— 命令解析 + 数据洞察
//   2) 大模型（可选，配置后由用户明确发送）—— 自由对话、复杂意图
//
// 设计原则：
//   - 不联网也能完整使用（核心能力不依赖大模型）
//   - 大模型返回的任何"动作"都必须先经用户确认，绝不静默改数据
//   - 密钥明文保存在本机；仅明确发送时交给配置的服务，可随时清除

import { parseCommand, resolveLocalShortcut, preview, dateKey } from './command.js';
import { INPUT_RULES, inRange } from './input-rules.js';

const monthOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

export const AGENT_STORAGE_KEY = 'lime-agent-v1';
export const AGENT_SESSION_KEY = 'lime-agent-session-v1';
export const AGENT_SESSION_LIMIT = 20;
const KEY = AGENT_STORAGE_KEY;
const SESSION_ID = /^[A-Za-z0-9_-]{4,40}$/;

export const DEFAULT_AGENT = {
  provider: 'none',      // 'none' | 'openai' | 'deepseek' | 'custom'
  apiKey: '',
  baseUrl: '',
  model: '',
  persona: '你是「青柠」，一个简洁、可靠的个人办公助理。负责记账、待办、健康打卡和工作提醒。使用正式、清晰的中文，不使用表情符号；只根据已有数据回答，信息不足时说明限制。',
  autoInsight: true,
  autoModels: true       // 保存有效配置后自动读取 /models；可在设置里关闭
};

const PROVIDERS = {
  openai: { base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  deepseek: { base: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  custom: { base: '', model: '' }
};

function configObject(cfg) {
  return cfg && typeof cfg === 'object' && !Array.isArray(cfg);
}

function cleanConfig(cfg) {
  const result = { ...DEFAULT_AGENT };
  if (!configObject(cfg)) return result;
  for (const key of ['apiKey', 'baseUrl', 'model', 'persona']) {
    if (typeof cfg[key] === 'string') result[key] = cfg[key];
  }
  if (['none', ...Object.keys(PROVIDERS)].includes(cfg.provider)) result.provider = cfg.provider;
  if (typeof cfg.autoInsight === 'boolean') result.autoInsight = cfg.autoInsight;
  if (typeof cfg.autoModels === 'boolean') result.autoModels = cfg.autoModels;
  return result;
}

function readAgentRecord(raw) {
  try { return JSON.parse((raw === undefined ? localStorage.getItem(KEY) : raw) || '{}'); }
  catch { return null; }
}

export function loadAgentConfig() {
  return cleanConfig(readAgentRecord());
}

// Preferences such as autoModels don't change the recipient of a conversation.
export function sameAgentService(a, b) {
  return ['provider', 'baseUrl', 'apiKey', 'model', 'persona'].every(key => a[key] === b[key]);
}

// The storage event only fires in *other* tabs. Same-tab writes reset subscribers synchronously.
const resetListeners = new Set();
function onStorage(event) {
  if (event.key === null) return clearAgentSession();
  if (event.key !== KEY) return;
  const before = cleanConfig(readAgentRecord(event.oldValue));
  const after = cleanConfig(readAgentRecord(event.newValue));
  if (!event.newValue || !sameAgentService(before, after)) clearAgentSession();
}
export function onAgentSessionReset(listener) {
  if (!resetListeners.size) globalThis.window?.addEventListener('storage', onStorage);
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
    if (!resetListeners.size) globalThis.window?.removeEventListener('storage', onStorage);
  };
}

/** storage 被禁用或写满时不让设置对话框崩溃；调用方可据 false 提示未保存。 */
export function saveAgentConfig(cfg) {
  if (!validateAgentConfig(cfg).valid) return false;
  const next = cleanConfig(cfg);
  const previous = readAgentRecord();
  const changed = !sameAgentService(cleanConfig(previous), next);
  // Rotate an opaque, non-secret id on service/key changes, not preference-only writes.
  // It lives in the same atomic storage write and is not part of the editable config.
  if (changed && configObject(previous)) {
    next.serviceId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  } else if (SESSION_ID.test(previous?.serviceId || '')) {
    next.serviceId = previous.serviceId;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    return false;
  }
  if (changed) clearAgentSession();
  return true;
}

/** 彻底删除保存的 AI 配置（地址、模型、Key、人设），而不是写入一份空配置。 */
export function resetAgentConfig() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    return false;
  }
  return clearAgentSession();
}

function cleanSessionMessage(message) {
  if (!configObject(message) || !['user', 'assistant'].includes(message.role)) return null;
  if (typeof message.content !== 'string') return null;
  const content = message.content.trim();
  if (!content || content.length > 20_000) return null;
  return { role: message.role, content };
}

// A suspended tab can miss storage events. Never copy the API key or persona into history.
function sessionRecipient() {
  const record = readAgentRecord();
  const config = cleanConfig(record);
  const { endpoint, model } = validateAgentConfig(config);
  const id = SESSION_ID.test(record?.serviceId || '') ? record.serviceId : '';
  return JSON.stringify([config.provider, endpoint, model, id]);
}

/** AI 会话只存在当前标签页的 sessionStorage：刷新仍在，关掉页面即消失，可被彻底清除。 */
export function loadAgentSession() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = JSON.parse(sessionStorage.getItem(AGENT_SESSION_KEY) || 'null');
    if (!configObject(raw) || typeof raw.id !== 'string' || !SESSION_ID.test(raw.id)) return null;
    if (raw.recipient !== sessionRecipient()) {
      sessionStorage.removeItem(AGENT_SESSION_KEY);
      return null;
    }
    const messages = (Array.isArray(raw.messages) ? raw.messages : [])
      .map(cleanSessionMessage).filter(Boolean).slice(-AGENT_SESSION_LIMIT);
    return messages.length ? { id: raw.id, messages } : null;
  } catch {
    return null;
  }
}

export function saveAgentSession(session) {
  try {
    if (typeof sessionStorage === 'undefined') return false;
    if (!configObject(session) || typeof session.id !== 'string' || !SESSION_ID.test(session.id)) return false;
    const messages = (Array.isArray(session.messages) ? session.messages : [])
      .map(cleanSessionMessage).filter(Boolean).slice(-AGENT_SESSION_LIMIT);
    if (!messages.length) {
      sessionStorage.removeItem(AGENT_SESSION_KEY);
      return true;
    }
    sessionStorage.setItem(AGENT_SESSION_KEY, JSON.stringify({ id: session.id, messages, recipient: sessionRecipient() }));
    return true;
  } catch {
    return false;
  }
}

export function clearAgentSession() {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(AGENT_SESSION_KEY);
    return true;
  } catch {
    return false;
  } finally {
    for (const listener of resetListeners) listener();
  }
}

/* ============================================================
 *  一、本地规则引擎（离线）
 * ============================================================ */

/** 今日 + 逾期未完成；逾期先，其次优先级与截止时间，不把数组顺序当紧急度。 */
function dueTodos(state, day) {
  const priority = { high: 0, medium: 1, low: 2 };
  return (Array.isArray(state.todos) ? state.todos : [])
    .filter(t => t && !t.done && validDate(t.date) && t.date <= day)
    .sort((a, b) => Number(b.date < day) - Number(a.date < day) ||
      (priority[a.priority] ?? 1) - (priority[b.priority] ?? 1) ||
      a.date.localeCompare(b.date) ||
      (validTime(a.time) ? a.time : '24:00').localeCompare(validTime(b.time) ? b.time : '24:00') ||
      String(a.text).localeCompare(String(b.text)));
}

/** 今天的健康/工作快报 —— 完全本地，不需要联网 */
export function buildDailyBrief(state = {}, now = new Date()) {
  state = state || {};
  const lines = [];
  const d = dateKey(now);
  const water = (Array.isArray(state.water?.[d]) ? state.water[d] : [])
    .reduce((a, b) => a + (positiveNumber(b?.ml, 100_000) ? b.ml : 0), 0);
  const steps = state.steps?.[d] || 0;
  const study = state.study?.[d] || 0;
  const todos = dueTodos(state, d);
  const waterGoal = positiveNumber(state.settings?.waterGoal, 100_000) ? state.settings.waterGoal : 2000;

  lines.push(`今天是 ${now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}。`);
  if (todos.length) {
    lines.push(`今日及逾期还有 ${todos.length} 件待办未完成，优先处理「${todos[0].text}」。`);
  } else {
    lines.push('今日和逾期待办已清空。');
  }
  if (water > 0) lines.push(`今天已记录 ${water}ml 饮水${water < waterGoal ? `，距离目标 ${waterGoal}ml 还差 ${waterGoal - water}ml` : `，目标 ${waterGoal}ml 已达标`}。`);
  else lines.push(`今天暂无饮水记录，目标 ${waterGoal}ml。`);
  if (steps > 0) lines.push(`今天已记录 ${steps.toLocaleString()} 步。`);
  if (study > 0) lines.push(`今天累计专注学习了 ${Math.round(study / 60)} 分钟。`);

  const exp = (Array.isArray(state.ledger) ? state.ledger : [])
    .filter(r => r?.type === 'expense' && validDate(r.date) && r.date.startsWith(monthOf(now)) && positiveNumber(r.amount, 1_000_000_000));
  if (exp.length) {
    const total = exp.reduce((a, b) => a + b.amount, 0);
    lines.push(`本月已记录支出 ¥${total.toFixed(2)}，共 ${exp.length} 笔。`);
  }
  return lines.join(' ');
}

function monthExpenses(state, now) {
  return (Array.isArray(state?.ledger) ? state.ledger : [])
    .filter(r => r?.type === 'expense' && validDate(r.date) && r.date.startsWith(monthOf(now)) && positiveNumber(r.amount, 1_000_000_000));
}

/** 预算告警仅针对传入的参考值；不把默认值当作用户设置。 */
export function budgetAlert(state, budget = 3000, now = new Date()) {
  if (!positiveNumber(budget, 1_000_000_000)) return null;
  const total = monthExpenses(state, now).reduce((a, b) => a + b.amount, 0);
  if (total > budget) return `本月已记录支出 ¥${total.toFixed(2)}，已超出参考预算 ¥${budget}。`;
  if (total > budget * 0.8) return `本月已记录支出 ¥${total.toFixed(2)}，接近参考预算 ¥${budget}。`;
  return null;
}

/** 只有日累计学习秒数，不能据此推断连续专注或久坐。 */
export function breakReminder(state, now = new Date()) {
  const study = state?.study?.[dateKey(now)] || 0;
  return Number.isFinite(study) && study > 50 * 60
    ? `今天累计专注 ${Math.round(study / 60)} 分钟；累计记录不能确定本轮久坐时长，如已久坐，建议短暂活动。` : null;
}

/* ============================================================
 *  二、意图理解：先本地，后大模型
 * ============================================================ */

/**
 * 处理用户的一句话，返回 { intent, reply, needConfirm, shortcut? }
 * 优先走本地规则（快、免费、离线可用）
 */
/** Explicit analysis/rewrite requests should reach the assistant, not become a dated todo. */
export function looksLikeAssistantRequest(text) {
  const value = String(text || '').trim();
  const ask = '(?:帮我|请|能不能|可以|麻烦|给我|替我|为我|帮忙)';
  const work = '(?:总结|分析|解释|建议|润色|翻译|规划|复盘|整理|汇总|列成|写成|写|生成|起草|改写|扩写|缩写|提炼|设计|比较|评估|推荐|检查)';
  return new RegExp(`${ask}[^，。；;]{0,12}${work}`).test(value) ||
    new RegExp(`^(?:总结|分析|解释|建议|润色|翻译|规划|复盘|整理|汇总|起草|改写)(?:一下|下|这|今天|本周|本月|份|篇|个)`).test(value);
}
export function understand(text, state, now = new Date()) {
  if (looksLikeAssistantRequest(text)) return { intent: null, reply: null, needConfirm: false, needLLM: true };
  const local = parseCommand(text, now);
  if (local) {
    return {
      intent: local,
      reply: `请确认操作：${preview(local)}`,
      needConfirm: true
    };
  }

  const shortcut = resolveLocalShortcut(text);
  if (shortcut) {
    const pages = {
      home: '首页',
      todo: '待办',
      study: '专注',
      habits: '健康打卡',
      sport: '运动',
      ledger: '账本',
      calendar: '日历与提醒',
      notes: '便签知识库',
      projects: '项目看板',
      bookmarks: '网址导航',
      toolbox: '工具箱',
      standup: '工作日报',
      weather: '天气',
      me: '偏好设置'
    };
    const pageName = pages[shortcut.page] || '对应';
    return {
      shortcut, intent: null, needConfirm: false,
      reply: shortcut.kind === 'prefill' ? `可打开${pageName}并预填表单；尚未保存记录。` : `可打开${pageName}页面。`
    };
  }

  // 只回答本地数据确实能够支持的咨询，不能用宽泛关键词代替用户的问题。
  const q = String(text || '').trim().replace(/[?？。！!]+$/, '');
  if (/^(?:今日|今天)?(?:快报|简报|总结|怎么样)$|^今天(?:做了什么|有什么待办|要做什么)$/.test(q)) {
    return { intent: null, reply: buildDailyBrief(state, now), needConfirm: false };
  }
  if (/^(?:(?:本月|这个月)(?:消费|支出|账单|花了多少)(?:元|钱)?|(?:消费|支出|账单)(?:总结)?|花了多少(?:元|钱)?)$/.test(q)) {
    const expenses = monthExpenses(state, now);
    const reply = expenses.length ? `本月已记录支出 ¥${expenses.reduce((sum, r) => sum + r.amount, 0).toFixed(2)}，共 ${expenses.length} 笔；仅依据本地账目。`
      : '本月暂无有效支出记录；无法据此判断实际消费金额。';
    return { intent: null, reply, needConfirm: false };
  }
  if (/^(?:(?:本月|这个月)?预算(?:怎么样|多少|情况|超了吗)?|是否超出预算)$/.test(q)) {
    const reply = budgetAlert(state, 3000, now) || '按参考预算 ¥3000，本月已记录支出未超过该值；参考预算并非已设置的个人预算。';
    return { intent: null, reply, needConfirm: false };
  }
  if (/^(?:累(?:了)?|休息(?:一下)?|(?:我)?(?:需要|该)?休息(?:吗)?|久坐提醒|摸鱼)$/.test(q)) {
    return { intent: null, reply: breakReminder(state, now) || '目前没有连续久坐时长数据，无法判断是否需要休息；如已久坐，建议短暂活动。', needConfirm: false };
  }

  // 本地不懂 → 仅标记可咨询 AI，由 UI 在用户明确发送后调用。
  return { intent: null, reply: null, needConfirm: false, needLLM: true };
}

/* ============================================================
 *  三、大模型调用（可选）
 * ============================================================ */

/** 保存允许停用服务/不保存密钥；实际请求必须校验完整配置和密钥。 */
export function validateAgentConfig(cfg, { requireKey = false } = {}) {
  const invalid = reply => ({ valid: false, endpoint: '', model: '', error: 'invalid_config', reply });
  if (!configObject(cfg)) return invalid('AI 配置无效，请重新填写。');
  if (cfg.provider === 'none') {
    return requireKey ? invalid('请先选择 AI 服务提供方。') : { valid: true, endpoint: '', model: '' };
  }
  if (!Object.hasOwn(PROVIDERS, cfg.provider)) return invalid('请选择有效的 AI 服务提供方。');
  if (cfg.baseUrl !== undefined && typeof cfg.baseUrl !== 'string') return invalid('请填写有效的 AI 服务地址。');
  let endpoint;
  try { endpoint = resolveAgentEndpoint(cfg); }
  catch (error) { return invalid(error.message); }
  if (cfg.model !== undefined && typeof cfg.model !== 'string') return invalid('请填写有效的 AI 模型名称。');
  const model = cfg.model?.trim() || PROVIDERS[cfg.provider].model;
  if (!model || /[\u0000-\u001f\u007f]/.test(model)) return invalid('请填写有效的 AI 模型名称。');
  if (cfg.apiKey !== undefined && typeof cfg.apiKey !== 'string' ||
    typeof cfg.apiKey === 'string' && /[\u0000-\u001f\u007f]/.test(cfg.apiKey) ||
    requireKey && !cfg.apiKey?.trim()) return invalid('请填写有效的 API Key。');
  return { valid: true, endpoint, model };
}

export function isLLMReady(cfg = loadAgentConfig()) {
  return validateAgentConfig(cfg, { requireKey: true }).valid;
}

/** 统一设置校验与实际发送地址；不允许凭据/参数/片段或远程明文传输。 */
export function resolveAgentEndpoint(cfg = loadAgentConfig()) {
  if (!configObject(cfg) || !Object.hasOwn(PROVIDERS, cfg.provider)) {
    throw new Error('请选择有效的 AI 服务提供方。');
  }
  const raw = cfg.baseUrl || PROVIDERS[cfg.provider].base;
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('请填写 AI 服务地址。');
  const base = raw.trim();
  if (!/^https?:\/\//i.test(base) || /[\s\\?#]/.test(base)) {
    throw new Error('AI 服务地址必须是完整 HTTP(S) URL，不能含查询参数或片段。');
  }
  let url;
  try { url = new URL(base); } catch { throw new Error('AI 服务地址格式不正确。'); }
  if (url.username || url.password || base.slice(base.indexOf('://') + 3).split('/')[0].includes('@')) {
    throw new Error('AI 服务地址不能包含用户名或密码。');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('远程 AI 服务必须使用 HTTPS；仅 localhost、127.0.0.1 或 ::1 可使用 HTTP。');
  }
  // WHATWG URL 会把 127.1 / 十六进制主机规范化为回环；明文例外只接受明确的三个主机。
  const authority = base.slice(base.indexOf('://') + 3).split('/')[0];
  const inputHost = authority.startsWith('[') ? authority.slice(0, authority.indexOf(']') + 1)
    : authority.split(':')[0];
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(inputHost.toLowerCase())) {
    throw new Error('本地 HTTP 地址请使用 localhost、127.0.0.1 或 [::1]。');
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/chat/completions')) url.pathname += '/chat/completions';
  return url.href;
}

/** Pull the provider's model ids from the OpenAI-compatible `/models` endpoint. */
export async function listAgentModels(cfg = loadAgentConfig(), options = {}) {
  const validation = validateAgentConfig(cfg, { requireKey: true });
  if (!validation.valid) return { ok: false, models: [], error: validation.error, reply: validation.reply };
  const signal = options?.signal;
  const aborted = { ok: false, models: [], error: 'aborted', reply: '已取消拉取模型。' };
  if (signal?.aborted) return aborted;
  const timeoutMs = positiveNumber(options?.timeoutMs, 60_000) ? options.timeoutMs : 15_000;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    const base = validation.endpoint.replace(/\/chat\/completions$/, '');
    const response = await fetch(`${base}/models`, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      headers: { Accept: 'application/json', Authorization: `Bearer ${cfg.apiKey.trim()}` },
      signal: controller.signal,
      referrerPolicy: 'no-referrer'
    });
    if (signal?.aborted) return aborted;
    if (!response?.ok) {
      const status = Number.isInteger(response?.status) ? `（HTTP ${response.status}）` : '';
      return { ok: false, models: [], error: 'http', reply: `拉取模型失败${status}，请检查服务地址和 API Key；也可以手动填写模型名称。` };
    }
    const data = await response.json();
    if (signal?.aborted) return aborted;
    const list = Array.isArray(data?.data) ? data.data
      : Array.isArray(data?.models) ? data.models : [];
    const models = [...new Set(list
      .map(item => typeof item === 'string' ? item : item?.id)
      .filter(id => typeof id === 'string' && id.trim() && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id))
      .map(id => id.trim()))].slice(0, 500);
    if (!models.length) return { ok: false, models: [], error: 'empty', reply: '服务返回了空模型列表；可以手动填写模型名称。' };
    return { ok: true, models, reply: `已拉取 ${models.length} 个模型；可从输入框的候选列表选择。` };
  } catch (error) {
    if (signal?.aborted) return aborted;
    return {
      ok: false, models: [], error: error?.name === 'AbortError' ? 'timeout' : 'network',
      reply: error?.name === 'AbortError' ? '拉取模型超时，请稍后重试。' : '无法连接模型列表接口，可能是网络或跨域限制。'
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function llmError(error, reply, status) {
  return { reply, actions: [], error, ...(Number.isInteger(status) ? { status } : {}) };
}

export const AGENT_CONNECTION_PROMPT = '这是一次 API 连接测试，不包含个人数据。请只回复“连接测试成功”，不要生成任何动作。';

/** 显式配置的单次合成探测；不读取保存配置、不发送摘要/自定义人设、不返回模型文本或动作。 */
export async function checkAgentConnection(cfg, options = {}) {
  const validation = validateAgentConfig(cfg, { requireKey: true });
  if (!validation.valid) return { ok: false, error: validation.error, reply: validation.reply, actions: [] };
  const result = await askLLM(AGENT_CONNECTION_PROMPT, {
    provider: cfg.provider, baseUrl: cfg.baseUrl, model: validation.model,
    apiKey: cfg.apiKey, persona: DEFAULT_AGENT.persona
  }, null, { signal: options?.signal, timeoutMs: options?.timeoutMs ?? 10_000 });
  if (!result || result.error) {
    return {
      ok: false, error: result?.error || 'invalid_config',
      reply: result?.reply || 'AI 连接测试配置无效。', actions: [],
      ...(Number.isInteger(result?.status) ? { status: result.status } : {})
    };
  }
  return { ok: true, reply: '连接测试成功；仅验证本次地址、模型和测试密钥，未执行任何动作。', actions: [] };
}

function parseLLMContent(content) {
  const markers = [...content.matchAll(/^ACTIONS:\s*/gm)];
  if (!markers.length) {
    return /ACTIONS:/i.test(content) ? llmError('invalid_response', 'AI 返回的动作格式无效，未生成任何操作。')
      : { reply: content.trim(), actions: [] };
  }
  if (markers.length !== 1) return llmError('invalid_response', 'AI 返回了重复动作字段，未生成任何操作。');
  const marker = markers[0];
  let actions;
  try { actions = JSON.parse(content.slice(marker.index + marker[0].length).trim()); }
  catch { return llmError('invalid_response', 'AI 返回的动作 JSON 无效，未生成任何操作。'); }
  if (!Array.isArray(actions) || actions.length > 20 || actions.some(a => !normalizeAction(a))) {
    return llmError('invalid_response', 'AI 返回的动作未通过安全校验，未生成任何操作。');
  }
  return { reply: content.slice(0, marker.index).trim(), actions };
}

/**
 * 统一的 OpenAI 兼容 /chat/completions 请求通道。
 * 供 askLLM 与 ai-assist.js 共同使用：含严格配置校验、超时取消、响应长度和 finish_reason 保护。
 */
export async function requestChatCompletion(options = {}, cfg = loadAgentConfig()) {
  if (!configObject(cfg) || !cfg.provider || cfg.provider === 'none' ||
    cfg.apiKey === undefined || typeof cfg.apiKey === 'string' && !cfg.apiKey.trim()) {
    return { ok: false, unconfigured: true, error: 'unconfigured', reply: '尚未配置有效的 AI 接口密钥。' };
  }
  const validation = validateAgentConfig(cfg, { requireKey: true });
  if (!validation.valid) return { ok: false, error: validation.error, reply: validation.reply };
  const { endpoint, model } = validation;
  const {
    systemPrompt = '',
    userPrompt = '',
    messages: customMessages = null,
    maxTokens,
    temperature = 0.2,
    signal,
    timeoutMs = 20_000
  } = options || {};

  if (!positiveNumber(timeoutMs, 600_000) || signal &&
    (typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
    return { ok: false, error: 'invalid_config', reply: 'AI 请求超时或取消参数无效。' };
  }
  if (signal?.aborted) return { ok: false, error: 'aborted', reply: 'AI 请求已取消，未生成任何操作。' };

  const messages = Array.isArray(customMessages) && customMessages.length
    ? customMessages
    : [
        ...(systemPrompt ? [{ role: 'system', content: String(systemPrompt) }] : []),
        { role: 'user', content: String(userPrompt ?? '') }
      ];

  const payload = {
    model: model.trim(),
    messages,
    temperature: typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : 0.2
  };
  if (positiveNumber(maxTokens, 32_000)) {
    payload.max_tokens = Math.round(maxTokens);
  }

  const controller = new AbortController();
  let timeout, cancellation;
  let stopReason = null;
  let cancel;
  const stopped = new Promise((_, reject) => { cancel = reject; });
  const stop = reason => {
    if (stopReason) return;
    stopReason = reason;
    cancel(new Error(reason));
    controller.abort();
  };
  cancellation = () => stop('aborted');
  signal?.addEventListener('abort', cancellation, { once: true });
  timeout = setTimeout(() => stop('timeout'), timeoutMs);

  try {
    const request = async () => {
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey.trim()}` },
        body: JSON.stringify(payload)
      });
      if (!response?.ok) {
        const status = Number.isInteger(response?.status) ? `（HTTP ${response.status}）` : '';
        return { ok: false, error: 'http', status: response?.status, reply: `AI 服务请求失败${status}，请检查服务地址、模型和 API Key。` };
      }
      let data;
      try { data = await response.json(); }
      catch { return { ok: false, error: 'invalid_response', reply: 'AI 服务返回了无效 JSON，未生成任何操作。' }; }
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim() || content.length > 100_000 ||
        !Array.isArray(data.choices) || !configObject(data.choices[0]?.message) ||
        ['length', 'content_filter', 'tool_calls'].includes(data.choices[0]?.finish_reason)) {
        return { ok: false, error: 'invalid_response', reply: 'AI 服务返回的内容缺失、被截断或格式不正确，未生成任何操作。' };
      }
      return { ok: true, content };
    };
    return await Promise.race([request(), stopped]);
  } catch (e) {
    if (stopReason === 'timeout') return { ok: false, error: 'timeout', reply: 'AI 请求超时，已停止等待，请稍后重试。' };
    if (stopReason === 'aborted' || e?.name === 'AbortError') return { ok: false, error: 'aborted', reply: 'AI 请求已取消，未生成任何操作。' };
    return { ok: false, error: 'network', reply: '无法连接 AI 服务，请检查网络、服务地址及跨域设置。' };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancellation);
  }
}

/**
 * OpenAI / DeepSeek 兼容接口；仅发送 text，state 必须由调用方显式传入。
 * 第四参数可传 { signal, timeoutMs }；失败提供可展示的 reply/error，未配置仍返回 null。
 * 返回的 actions 只是经 schema 检查的建议，必须由用户确认后才执行。
 */
export async function askLLM(text, cfg = loadAgentConfig(), state = null, options = {}) {
  // 保持未启用/无密钥时返回 null 的旧契约；其他无效配置提供明确错误。
  if (!configObject(cfg) || !cfg.provider || cfg.provider === 'none' ||
    cfg.apiKey === undefined || typeof cfg.apiKey === 'string' && !cfg.apiKey.trim()) return null;
  const validation = validateAgentConfig(cfg, { requireKey: true });
  if (!validation.valid) return llmError(validation.error, validation.reply);
  const { signal, timeoutMs = 30_000 } = options || {};
  const history = Array.isArray(options?.history)
    ? options.history
      .filter(message => configObject(message) &&
        ['user', 'assistant'].includes(message.role) &&
        typeof message.content === 'string' && message.content.trim() &&
        message.content.length <= 20_000)
      .slice(-8)
    : [];

  const sys = [
    cfg.persona || DEFAULT_AGENT.persona,
    `今天是 ${dateKey(new Date())}。`,
    '用户正在使用个人办公工作台。使用正式、简洁的中文，不使用表情符号；没有数据依据时说明限制。',
    '一句话可能包含多条互相独立的指令：为每条指令各生成一个 action，按用户说出的顺序返回，不要合并或只处理第一条。',
    '你可以建议动作，但必须以 JSON 数组返回，格式如：',
    '[{"kind":"ledger","type":"expense","amount":28,"note":"午饭","cat":"吃饭"}]',
    '可选 kind：ledger / todo / water / steps / study。不需要动作时返回空数组。不得输出 focus、reminder、navigate 或其他动作；启动计时和相对提醒仅由本地明确命令处理。',
    '数值必须是正数且有明确依据；steps 表示设置今天总步数，不是累加。',
    'todo 的 date 为 YYYY-MM-DD，time 可选且为 HH:mm；不要猜测模糊数字或意图。',
    '回答要简短（不超过 100 字），最后单独一行输出 ACTIONS: <json>'
  ].join('\n');

  const messages = [
    { role: 'system', content: sys },
    ...(state !== null && state !== undefined ? [{ role: 'system', content: '当前数据摘要：' + buildDailyBrief(state) }] : []),
    ...history,
    { role: 'user', content: String(text ?? '') }
  ];

  const res = await requestChatCompletion({ messages, temperature: 0.4, signal, timeoutMs }, cfg);
  if (!res.ok) return llmError(res.error, res.reply, res.status);
  return parseLLMContent(res.content);
}

function positiveNumber(value, max, min = 0) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value >= min && value <= max;
}

function safeText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max &&
    [...value].every(char => {
      const cp = char.codePointAt(0);
      return char !== '<' && char !== '>' && cp >= 32 && cp !== 127 &&
        !(cp >= 0x202a && cp <= 0x202e) && !(cp >= 0x2066 && cp <= 0x2069);
    });
}

function validDate(value) {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1900 && year <= 2100 && date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validTime(value) {
  return typeof value === 'string' && value.length === 5 && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

const ACTION_FIELDS = {
  ledger: ['kind', 'type', 'amount', 'note', 'cat'],
  todo: ['kind', 'text', 'date', 'time', 'timed', 'priority', 'tag'],
  water: ['kind', 'ml'], steps: ['kind', 'steps'], study: ['kind', 'minutes']
};

/** 严格验证模型输出，不用绝对值/默认数字把无效 action 变成有效记录。 */
export function normalizeAction(a) {
  if (!configObject(a) || !Object.hasOwn(ACTION_FIELDS, a.kind) ||
    Object.keys(a).some(key => !ACTION_FIELDS[a.kind].includes(key))) return null;
  switch (a.kind) {
    case 'ledger': {
      if (!['income', 'expense'].includes(a.type) || !positiveNumber(a.amount, 1_000_000_000, 0.000001) ||
        a.note !== undefined && !safeText(a.note, 300) || a.cat !== undefined && !safeText(a.cat, 80)) return null;
      return { kind: 'ledger', payload: {
        type: a.type, amount: a.amount, note: a.note?.trim() || 'AI 记账', cat: a.cat?.trim() || '其他'
      } };
    }
    case 'todo': {
      if (!safeText(a.text, 300) || a.date !== undefined && !validDate(a.date) ||
        a.time !== undefined && a.time !== '' && !validTime(a.time) ||
        a.timed !== undefined && typeof a.timed !== 'boolean' ||
        a.priority !== undefined && !['low', 'medium', 'high'].includes(a.priority) ||
        a.tag !== undefined && !safeText(a.tag, 80)) return null;
      const payload = { text: a.text.trim(), date: a.date ?? dateKey(new Date()) };
      if (a.time !== undefined) Object.assign(payload, { time: a.time, timed: Boolean(a.time) });
      else if (a.timed === true) return null;
      if (a.priority !== undefined) payload.priority = a.priority;
      if (a.tag !== undefined) payload.tag = a.tag.trim();
      return { kind: 'todo', payload };
    }
    case 'water':
      return inRange(a.ml, INPUT_RULES.water) ? { kind: 'water', payload: { ml: a.ml } } : null;
    case 'steps':
      return inRange(a.steps, INPUT_RULES.steps) ? { kind: 'steps', payload: { steps: a.steps } } : null;
    case 'study':
      return positiveNumber(a.minutes, 1440) ? { kind: 'study', payload: { minutes: a.minutes } } : null;
    default:
      return null;
  }
}
