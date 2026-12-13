<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { asset } from '../lib/assets.js';
import { useWorkbench } from '../composables/useWorkbench.js';
import { readLocalImage } from '../../js/media.js';
import {
  DEFAULT_AGENT, loadAgentConfig, saveAgentConfig, validateAgentConfig, isLLMReady,
  checkAgentConnection, listAgentModels, resetAgentConfig, sameAgentService
} from '../../js/agent.js';
import { useAIRequest } from '../lib/ai-request.js';
import { getRolePresetLinks } from '../../js/roles.js';

const wb = useWorkbench();

const PAGE_NAMES = {
  home: '今天',
  todo: '任务',
  projects: '项目',
  study: '专注',
  standup: '日报',
  calendar: '日历',
  bookmarks: '网址导航',
  notes: '知识库',
  toolbox: '工具箱',
  ledger: '账本',
  habits: '习惯',
  sport: '运动',
  weather: '天气',
  me: '设置'
};

const roleOptions = computed(() => wb.ROLE_IDS.map(id => wb.ROLE_PROFILES[id]));
const roleImportLinks = ref(false);

function pickRoleInSettings(roleId) {
  if (wb.applyRoleFrame(roleId, { seedLinks: roleImportLinks.value })) roleImportLinks.value = false;
}

function importRoleWebsitesOnly() {
  wb.importWebsitePresets(getRolePresetLinks(wb.currentRole.value.id));
}

const settingsSections = [
  { id: 'settings-role', label: '角色' },
  { id: 'settings-identity', label: '形象' },
  { id: 'settings-appearance', label: '外观' },
  { id: 'settings-goals', label: '目标' },
  { id: 'settings-ai', label: 'AI' },
  { id: 'settings-data', label: '数据' }
];
const activeSection = ref(settingsSections[0].id);
watch(() => wb.focusEntity?.value, target => {
  if (target?.kind !== 'settings' || !settingsSections.some(item => item.id === target.id)) return;
  jumpTo(target.id);
  wb.consumeFocusEntity(target);
}, { immediate: true });

async function jumpTo(id) {
  activeSection.value = id;
  await nextTick();
  const heading = document.getElementById(id)?.querySelector('h2');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  // A pinned navigation button can be used while deep in a long form.
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'instant' });
}

/* ---------------- 形象 ---------------- */
const identity = reactive({
  workspaceName: wb.state.settings.workspaceName || '',
  displayName: wb.state.settings.displayName || '',
  avatar: wb.state.settings.avatar || '',
  avatarImage: wb.state.settings.avatarImage || ''
});
const avatarBusy = ref(false);
const avatarInput = ref(null);
// A blank draft should preview as a neutral placeholder, not a literal "我" avatar.
const hasIdentityDraft = computed(() =>
  Boolean(identity.displayName?.trim() || identity.avatar?.trim() || identity.avatarImage)
);

// Unrelated writes (including focus checkpoints from another tab) must not erase drafts.
for (const key of Object.keys(identity)) {
  watch(() => wb.state.settings[key], value => { identity[key] = value || ''; });
}

async function pickAvatar(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  avatarBusy.value = true;
  try {
    identity.avatarImage = await readLocalImage(file, { kind: 'avatar' });
    wb.showToast('头像已选择，保存后应用');
  } catch (error) {
    wb.showToast(error.message || '图片处理失败');
  } finally {
    avatarBusy.value = false;
  }
}

function removeAvatarImage() {
  identity.avatarImage = '';
  wb.showToast('已移除图片，保存后使用文字头像');
}

function saveIdentity() {
  const s = wb.state.settings;
  const name = identity.workspaceName.trim();
  if ([...name].length > 40) { wb.showToast('工作台名称最多 40 字'); return; }
  if ([...identity.displayName].length > 80) { wb.showToast('称呼最多 80 字'); return; }
  if ([...identity.avatar].length > 32) { wb.showToast('头像文字最多 32 字'); return; }
  s.workspaceName = name;
  s.displayName = identity.displayName.trim();
  s.avatar = identity.avatar.trim();
  s.avatarImage = identity.avatarImage;
  s.avatarAssetId = '';
  s.logoMode = 'default';
  s.logoImage = '';
  s.logoAssetId = '';
  if (wb.save()) wb.showToast('工作台名称与个人形象已保存');
}

/* ---------------- 美化 ---------------- */
// Swatches mirror the actual --scene-a/b/c colours in base.css. They used to be hand-written
// previews that drifted from the real backdrop, so the button and the page disagreed.
const presetList = [
  { id: 'aurora', name: '极光', css: 'linear-gradient(135deg,#78cdbe,#92a8dc 55%,#bad6e8)' },
  { id: 'mint', name: '薄荷', css: 'linear-gradient(135deg,#60c69e,#85cdc7 55%,#d9f0b8)' },
  { id: 'sunset', name: '日落', css: 'linear-gradient(135deg,#efa87a,#b48fcd 55%,#efc891)' },
  { id: 'plain', name: '纯净', css: 'linear-gradient(135deg,#dfe6ec,#f2f5f8)' },
  { id: 'ocean', name: '海雾蓝', css: 'linear-gradient(135deg,#49afc8,#6c9ad6 55%,#a0d8db)' },
  { id: 'paper', name: '暖纸', css: 'linear-gradient(135deg,#dbc89e,#cec1aa 55%,#e2d0b0)' },
  { id: 'forest', name: '森林', css: 'linear-gradient(135deg,#60a060,#86ac80 55%,#cbc682)' },
  { id: 'twilight', name: '暮紫', css: 'linear-gradient(135deg,#9c84cd,#7094c7 55%,#d2a5c6)' }
];
const accents = [
  { id: 'green', name: '青柠绿', color: '#287259' },
  { id: 'blue', name: '海雾蓝', color: '#34698a' },
  { id: 'violet', name: '鸢尾紫', color: '#725b94' },
  { id: 'amber', name: '琥珀金', color: '#8b632c' },
  { id: 'cyan', name: '湖水青', color: '#176d79' },
  { id: 'rose', name: '玫瑰', color: '#9b4369' },
  { id: 'graphite', name: '石墨', color: '#52616c' }
];
const themes = [
  { id: 'system', name: '跟随系统', icon: 'monitor' },
  { id: 'light', name: '浅色', icon: 'sun-medium' },
  { id: 'dark', name: '深色', icon: 'moon' }
];
const cardStyles = [
  { id: 'glass', name: '液态磨砂玻璃' },
  { id: 'solid', name: '纯净实色' },
  { id: 'hairline', name: '极简细边框' }
];
const bgInput = ref(null);
const bgBusy = ref(false);

async function pickBackground(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  bgBusy.value = true;
  try {
    const poster = await readLocalImage(file, { kind: 'background' });
    if (wb.updateAppearance({ backgroundImage: poster, backgroundAssetId: '' })) wb.showToast('桌面壁纸已应用');
  } catch (error) {
    wb.showToast(error.message || '壁纸处理失败');
  } finally {
    bgBusy.value = false;
  }
}
function removeBackground() {
  if (wb.updateAppearance({ backgroundImage: '', backgroundAssetId: '' })) wb.showToast('壁纸已移除');
}

/* ---------------- 工作与目标 ---------------- */
const work = reactive({
  onTime: wb.state.settings.onTime || '09:00',
  offTime: wb.state.settings.offTime || '18:00',
  breakStart: wb.state.settings.breakStart || '12:00',
  breakEnd: wb.state.settings.breakEnd || '13:00',
  waterGoal: wb.state.settings.waterGoal || 2000,
  stepGoal: wb.state.settings.stepGoal || 6000,
  breakMinutes: wb.breakMinutes?.value || 5
});
for (const key of Object.keys(work)) {
  watch(() => key === 'breakMinutes' ? wb.breakMinutes.value : wb.state.settings[key], value => { work[key] = value; });
}
function saveWork() {
  const on = work.onTime, off = work.offTime;
  const breakStart = work.breakStart, breakEnd = work.breakEnd;
  if (!/^\d{2}:\d{2}$/.test(on) || !/^\d{2}:\d{2}$/.test(off) || on === off) {
    wb.showToast('请选择有效的上班与下班时间');
    return;
  }
  if (!/^\d{2}:\d{2}$/.test(breakStart) || !/^\d{2}:\d{2}$/.test(breakEnd) ||
      breakStart === breakEnd) {
    wb.showToast('请选择有效的午休时间');
    return;
  }
  const water = Number(work.waterGoal), steps = Number(work.stepGoal);
  const bMins = Number(work.breakMinutes);
  if (!Number.isInteger(water) || water < 250 || water > 10000) { wb.showToast('饮水目标需为 250–10000 ml'); return; }
  if (!Number.isInteger(steps) || steps < 500 || steps > 50000) { wb.showToast('步数目标需为 500–50000'); return; }
  if (!Number.isInteger(bMins) || bMins < 1 || bMins > 120) { wb.showToast('默认休息时长需为 1–120 分钟'); return; }
  const settings = { onTime: on, offTime: off, breakStart, breakEnd, waterGoal: water, stepGoal: steps };
  if (wb.setBreakMinutes(bMins, settings)) wb.showToast('工作与目标设置已保存');
}

/* ---------------- 排班模板 ---------------- */
function dateOffset(days) {
  const d = new Date(wb.nowDate.value);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const shiftDate = ref(dateOffset(1));
const editingShiftId = ref(null);
const shift = reactive({
  name: '',
  onTime: wb.state.settings.onTime || '09:00',
  offTime: wb.state.settings.offTime || '18:00',
  breakStart: wb.state.settings.breakStart || '12:00',
  breakEnd: wb.state.settings.breakEnd || '13:00'
});
const upcomingSchedule = computed(() =>
  [...(wb.state.settings.workSchedule || [])]
    .filter(item => item.date >= wb.todayStr.value)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8)
);
function dateLabel(key) {
  const [, month, day] = String(key).split('-');
  return `${Number(month)} 月 ${Number(day)} 日`;
}
function resetShiftForm() {
  editingShiftId.value = null;
  Object.assign(shift, {
    name: '',
    onTime: wb.state.settings.onTime || '09:00',
    offTime: wb.state.settings.offTime || '18:00',
    breakStart: wb.state.settings.breakStart || '12:00',
    breakEnd: wb.state.settings.breakEnd || '13:00'
  });
}
function editShift(t) {
  editingShiftId.value = t.id;
  Object.assign(shift, {
    name: t.name, onTime: t.onTime, offTime: t.offTime,
    breakStart: t.breakStart, breakEnd: t.breakEnd
  });
}
watch(wb.replacementRevision, resetShiftForm);
function saveShiftTemplate() {
  const ok = editingShiftId.value
    ? wb.updateWorkTemplate(editingShiftId.value, { ...shift })
    : wb.addWorkTemplate({ ...shift });
  if (ok) resetShiftForm();
}
function applyShift(template, date = shiftDate.value) {
  wb.applyWorkSchedule({
    date,
    onTime: template.onTime,
    offTime: template.offTime,
    breakStart: template.breakStart,
    breakEnd: template.breakEnd
  });
}
function applyTomorrow(template) {
  applyShift(template, dateOffset(1));
}

/* ---------------- AI 连接 ---------------- */
const agent = reactive(loadAgentConfig());
const localStatus = '本地模式（未启用 AI）';
const agentStatus = ref(isLLMReady(agent) ? '已配置' : localStatus);
const probe = useAIRequest(agent, wb.replacementRevision);
const probeKind = ref('');
const agentTesting = computed(() => probe.busy.value && probeKind.value === 'connection');
const agentModelsBusy = computed(() => probe.busy.value && probeKind.value === 'models');
const probeDisabled = computed(() => agent.provider === 'none' || probe.busy.value);
const discoveredModels = ref([]);
const agentModelsReply = ref('');
const agentResult = ref('尚未验证；可先点击「探测可用模型」或「测试连接」验证接口。');

watch(probe.config, (next, previous) => {
  if (sameAgentService(next, previous)) return;
  Object.assign(agent, next);
  agentStatus.value = isLLMReady(next) ? '已配置' : localStatus;
}, { flush: 'sync' });
watch(probe.revision, () => {
  agentModelsReply.value = '';
  agentResult.value = '尚未验证；保存配置不等于连接成功。';
}, { flush: 'sync' });
watch(() => [agent.provider, agent.baseUrl, agent.apiKey], () => {
  discoveredModels.value = [];
}, { flush: 'sync' });

/** 走 js/agent.js 的 listAgentModels（同源解析 + 统一错误文案），结果喂给下方的模型标签。 */
async function loadAgentModels() {
  if (probeDisabled.value || !probe.sync()) return;
  const candidate = { ...agent };
  const validation = validateAgentConfig(candidate, { requireKey: true });
  if (!validation.valid) { agentModelsReply.value = validation.reply; return; }
  probeKind.value = 'models';
  const signal = probe.start();
  agentModelsReply.value = '正在拉取模型…';
  try {
    const result = await listAgentModels(candidate, { signal });
    if (!probe.current(signal)) return;
    // A model list may be partial. Never replace an explicit model just because it's missing.
    if (result.ok && result.models.length && !candidate.model.trim()) selectModelChip(result.models[0]);
    discoveredModels.value = (result.models || []).slice(0, 36);
    agentModelsReply.value = result.reply || (result.ok ? '已拉取模型。' : '拉取失败。');
  } finally {
    probe.finish(signal);
  }
}

function clearAllAgent() {
  probe.cancel();
  const revision = probe.revision.value;
  wb.askConfirm({
    title: '清除全部 AI 配置',
    message: '确定清除 AI 服务地址、模型、API Key、自定义人设和当前 AI 会话？此操作不可撤销。',
    confirmText: '确认清除',
    danger: true,
    onConfirm: () => {
      if (revision !== probe.revision.value || !probe.sync()) return;
      probe.cancel();
      if (!resetAgentConfig()) { wb.showToast('清除失败：本机存储不可用'); return; }
      Object.assign(agent, DEFAULT_AGENT);
      discoveredModels.value = [];
      agentStatus.value = localStatus;
      wb.showToast('已清除全部 AI 配置与当前会话');
    }
  });
}

const COMMON_MODELS = ['deepseek-chat', 'deepseek-reasoner', 'gpt-4o-mini', 'gpt-4o', 'claude-3-5-sonnet-latest', 'qwen-plus'];

watch(() => agent.provider, p => {
  if (p === 'deepseek' && !agent.model.trim()) agent.model = 'deepseek-chat';
  if (p === 'openai' && !agent.model.trim()) agent.model = 'gpt-4o-mini';
}, { flush: 'sync' });

const agentEndpoint = computed(() => {
  const v = validateAgentConfig(agent);
  return v.valid && v.endpoint ? `目标接口：${v.endpoint} · 当前模型：${v.model}` : v.reply || '';
});

function persistAgent() {
  if (!saveAgentConfig(agent)) { wb.showToast('保存失败：本机存储不可用'); return false; }
  agentStatus.value = isLLMReady(agent) ? '已配置未验证' : localStatus;
  return true;
}

function selectModelChip(m) {
  if (!probe.sync()) return;
  agent.model = m;
  if (isLLMReady(agent)) persistAgent();
}

async function saveAgent() {
  probe.cancel();
  if (!probe.sync()) return;
  const validation = validateAgentConfig(agent);
  if (!validation.valid) { wb.showToast('配置无效：' + validation.reply); return; }
  if (!persistAgent()) return;
  if (!agent.autoModels || !isLLMReady(agent)) {
    wb.showToast(agent.provider === 'none' ? '已切换为本地规则模式' : 'AI 配置已保存在本机；未发送请求');
    return;
  }
  wb.showToast('AI 配置已保存；正在读取模型列表');
  await loadAgentModels();
}
function clearAgentKey() {
  probe.cancel();
  const next = { ...loadAgentConfig(), apiKey: '' };
  if (agent.provider === 'none' || !validateAgentConfig(next).valid) next.provider = 'none';
  if (!saveAgentConfig(next)) {
    wb.showToast('清除失败：本机存储不可用，Key 仍在');
    return;
  }
  Object.assign(agent, next);
  agentStatus.value = localStatus;
  wb.showToast('已清除保存的 API Key');
}

function testAgent() {
  if (probeDisabled.value || !probe.sync()) return;
  const config = { ...agent };
  const v = validateAgentConfig(config, { requireKey: true });
  if (!v.valid) { agentResult.value = `未发送：${v.reply}`; return; }
  const revision = probe.revision.value;
  wb.askConfirm({
    title: 'API 连接测试',
    message: `确认向 ${new URL(v.endpoint).origin}（模型：${v.model}）发送一次固定连通性测试请求？不会发送任何个人工作台数据。`,
    confirmText: '发送测试',
    danger: false,
    onConfirm: async () => {
      if (probe.busy.value || revision !== probe.revision.value || !probe.sync()) return;
      probeKind.value = 'connection';
      const signal = probe.start();
      agentResult.value = '正在测试连接（最多 10 秒）…';
      try {
        const res = await checkAgentConnection(config, { timeoutMs: 10000, signal });
        if (!probe.current(signal)) return;
        if (res.ok) {
          agent.model = v.model;
          if (persistAgent()) agentStatus.value = '连接正常';
        }
        agentResult.value = res.reply;
      } catch {
        if (probe.current(signal)) agentResult.value = '连接测试未完成，请检查网络或服务设置。';
      } finally {
        probe.finish(signal);
      }
    }
  });
}

/* ---------------- 数据 ---------------- */
const importFile = ref(null);
function onImport(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  wb.askConfirm({
    title: '导入备份数据',
    message: '导入会替换任务、账目、习惯和提醒等主记录。完整备份还会替换项目、预算、日报归档、看板布局与外观等扩展数据。建议先导出备份，是否继续导入？',
    confirmText: '确认导入',
    danger: true,
    onConfirm: () => {
      wb.importBackupFile(file);
    }
  });
}
function clearData() {
  wb.askConfirm({
    title: '清空本机数据',
    message: '将清空工作台记录、项目、子步骤、周期规则、预算、日报草稿和归档，重置看板布局。保留外观偏好与 AI 配置。此操作不可撤销。',
    confirmText: '确认清空',
    danger: true,
    onConfirm: () => {
      wb.clearAllData();
    }
  });
}
</script>

<template>
  <div class="page-shell settings-page">
    <header class="page-head">
      <div>
        <h1>设置与美化</h1>
        <p class="sub">选择分区调整工作台，切换分区会保留未保存的输入。</p>
      </div>
    </header>

    <nav class="settings-nav" aria-label="设置分区">
      <button v-for="item in settingsSections" :key="item.id" type="button"
        :aria-current="activeSection === item.id ? 'true' : undefined"
        :aria-controls="item.id" @click="jumpTo(item.id)">
        {{ item.label }}
      </button>
    </nav>

    <!-- 职业身份与模块映射 -->
    <section v-show="activeSection === 'settings-role'" id="settings-role" class="panel glass rim">
      <div class="panel-head">
        <h2 class="panel-title">职业与导航</h2>
        <span class="badge badge-brand">{{ wb.currentRole.value.name }}</span>
      </div>
      <p class="tiny">选择角色后立即切换常用模块和快捷入口，保留自定义首页布局。</p>
      <div class="role-settings-controls">
        <label class="role-inline-check">
          <input v-model="roleImportLinks" type="checkbox" class="checkbox" />
          <span>本次切换时导入角色推荐网站</span>
        </label>
        <label class="role-inline-check">
          <input type="checkbox" class="checkbox" :checked="wb.extState.showAllModules" @change="wb.toggleShowAllModules()" />
          <span>侧栏始终显示全部 14 个模块</span>
        </label>
      </div>

      <div class="role-cards-grid">
        <button
          v-for="r in roleOptions"
          :key="r.id"
          type="button"
          class="role-setting-card"
          :class="{ 'is-active': wb.currentRole.value.id === r.id }"
          :aria-pressed="wb.currentRole.value.id === r.id"
          @click="pickRoleInSettings(r.id)"
        >
          <span class="role-card-top">
            <img :src="asset(`assets/icons/${r.icon}.svg`)" alt="" />
            <strong>{{ r.name }}</strong>
            <span class="role-card-tag">{{ r.badge }}</span>
          </span>
        </button>
      </div>

      <details class="role-details">
        <summary>比较各角色的常用模块</summary>
        <div v-for="r in roleOptions" :key="r.id">
          <strong>{{ r.name }}</strong>
          <p class="tiny">{{ r.tagline }}</p>
          <p class="tiny">{{ r.navPages.filter(p => p !== 'me').map(p => PAGE_NAMES[p] || p).join(' · ') }}</p>
        </div>
      </details>

      <div class="actions-row">
        <button class="btn btn-soft btn-sm" type="button" @click="wb.resetBlocksLayout()">
          <img :src="asset('assets/icons/rotate-ccw.svg')" alt="" />重置为当前角色的默认首页布局
        </button>
        <button class="btn btn-soft btn-sm" type="button" @click="importRoleWebsitesOnly">
          <img :src="asset('assets/icons/arrow-up-right.svg')" alt="" />导入当前角色推荐网站
        </button>
      </div>
    </section>

    <!-- 形象 -->
    <section v-show="activeSection === 'settings-identity'" id="settings-identity" class="panel glass rim">
      <div class="panel-head">
        <h2 class="panel-title">工作台与个人形象</h2>
        <span class="badge badge-brand">仅此设备 · 无需注册</span>
      </div>

      <div class="identity-row">
        <span class="identity-avatar" :class="{ 'has-image': identity.avatarImage }">
          <img v-if="identity.avatarImage" :src="identity.avatarImage" alt="头像预览" />
          <img v-else-if="!hasIdentityDraft" class="identity-avatar-placeholder" :src="asset('assets/icons/circle-user-round.svg')" alt="" />
          <template v-else>{{ identity.avatar.trim() || identity.displayName.trim().slice(0, 1) || '我' }}</template>
        </span>
        <div class="identity-copy">
          <strong>{{ identity.workspaceName.trim() || '青柠工作台' }}</strong>
          <small v-if="identity.displayName.trim()">首页会称呼你为「{{ identity.displayName.trim() }}」。</small>
          <small v-else>未设置称呼时，首页只显示通用问候。</small>
          <div class="identity-actions">
            <label class="btn btn-soft btn-sm file-btn" tabindex="0" role="button" aria-label="选择头像图片" @keydown.enter.prevent="avatarInput?.click()" @keydown.space.prevent="avatarInput?.click()">
              <img :src="asset('assets/icons/upload.svg')" alt="" />
              {{ avatarBusy ? '处理中…' : '选择头像图片' }}
              <input ref="avatarInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="pickAvatar" />
            </label>
            <button v-if="identity.avatarImage" class="btn btn-ghost btn-sm" type="button" @click="removeAvatarImage">
              移除图片
            </button>
          </div>
        </div>
      </div>

      <div class="form-grid identity-grid">
        <label class="field">
          <span>工作台名称</span>
          <input v-model="identity.workspaceName" class="input" maxlength="40" placeholder="青柠工作台" />
        </label>
        <label class="field">
          <span>首页怎么称呼你</span>
          <input v-model="identity.displayName" class="input" maxlength="80" placeholder="留空只显示通用问候" />
        </label>
        <label class="field">
          <span>图片缺失时的文字头像</span>
          <input v-model="identity.avatar" class="input" maxlength="32" placeholder="如：我、青柠、LM" />
        </label>
      </div>
      <p class="tiny">图片优先，文字作回退。支持 PNG、JPEG、WebP，头像会自动压缩为 256px 并为本地保存。</p>
      <div class="actions-row">
        <button class="btn btn-primary" type="button" @click="saveIdentity">
          <img :src="asset('assets/icons/check.svg')" alt="" />保存名称与形象
        </button>
      </div>
    </section>

    <!-- 主题与外观 -->
    <section v-show="activeSection === 'settings-appearance'" id="settings-appearance" class="panel glass rim">
      <div class="panel-head">
        <h2 class="panel-title">主题与外观</h2>
        <span class="badge">即时预览 · 自动保存</span>
      </div>

      <p class="group-label">桌面主题</p>
      <div class="preset-grid">
        <button
          v-for="p in presetList"
          :key="p.id"
          type="button"
          class="preset-btn"
          :class="{ 'is-active': wb.appearance.preset === p.id }"
          :aria-pressed="wb.appearance.preset === p.id"
          @click="wb.updateAppearance({ preset: p.id })"
        >
          <span class="preset-swatch" :style="{ background: p.css }" aria-hidden="true"></span>
          <span>{{ p.name }}</span>
        </button>
      </div>

      <p class="group-label">明暗外观</p>
      <div class="theme-grid">
        <button
          v-for="t in themes"
          :key="t.id"
          type="button"
          class="theme-btn"
          :class="{ 'is-active': wb.appearance.theme === t.id }"
          :aria-pressed="wb.appearance.theme === t.id"
          @click="wb.updateAppearance({ theme: t.id })"
        >
          <img :src="asset(`assets/icons/${t.icon}.svg`)" alt="" />
          {{ t.name }}
        </button>
      </div>

      <p class="group-label">品牌强调色</p>
      <div class="accent-row">
        <button
          v-for="a in accents"
          :key="a.id"
          type="button"
          class="accent-dot"
          :class="{ 'is-active': wb.appearance.accent === a.id }"
          :aria-pressed="wb.appearance.accent === a.id"
          :style="{ '--dot': a.color }"
          :aria-label="a.name"
          :title="a.name"
          @click="wb.updateAppearance({ accent: a.id })"
        />
        <span class="accent-name">{{ accents.find(a => a.id === wb.appearance.accent)?.name }}</span>
      </div>

      <p class="group-label">卡片质感</p>
      <div class="segmented">
        <button
          v-for="c in cardStyles"
          :key="c.id"
          type="button"
          :class="{ 'is-active': wb.appearance.cardStyle === c.id }"
          :aria-pressed="wb.appearance.cardStyle === c.id"
          @click="wb.updateAppearance({ cardStyle: c.id })"
        >{{ c.name }}</button>
      </div>

      <p class="group-label">布局密度</p>
      <div class="segmented">
        <button
          v-for="d in [{ id: 'compact', name: '紧凑' }, { id: 'standard', name: '标准' }, { id: 'comfortable', name: '宽松' }]"
          :key="d.id"
          type="button"
          :class="{ 'is-active': wb.appearance.density === d.id }"
          :aria-pressed="wb.appearance.density === d.id"
          @click="wb.updateAppearance({ density: d.id })"
        >{{ d.name }}</button>
      </div>

      <!-- 玻璃通透度：这是液态玻璃最直接的一档。数值越低，背后的光透得越多。 -->
      <p class="group-label">玻璃通透度（外壳）</p>
      <div class="slider-row">
        <input
          class="range"
          type="range"
          min="45"
          max="100"
          step="2"
          :value="Math.round(wb.appearance.opacity * 100)"
          aria-label="玻璃不透明度"
          @input="wb.updateAppearance({ opacity: Number($event.target.value) / 100 })"
        />
        <span class="slider-value numeric">{{ Math.round(wb.appearance.opacity * 100) }}%</span>
      </div>
      <p class="tiny">只影响侧栏、顶栏与弹层。为保证正文可读，最低 45%；内容卡片可在「卡片质感」中切换玻璃 / 实色。</p>

      <p class="group-label">背景色彩强度</p>
      <div class="slider-row">
        <input
          class="range"
          type="range"
          min="35"
          max="115"
          step="5"
          :value="Math.round(wb.appearance.sceneIntensity * 100)"
          aria-label="背景色彩强度"
          @input="wb.updateAppearance({ sceneIntensity: Number($event.target.value) / 100 })"
        />
        <span class="slider-value numeric">{{ Math.round(wb.appearance.sceneIntensity * 100) }}%</span>
      </div>
      <p class="tiny">觉得背景太深或太淡时调这里；它只改变极光/光斑浓度，不影响文字与卡片。</p>

      <p class="group-label">外壳虚化</p>
      <div class="slider-row">
        <input
          class="range"
          type="range"
          min="0"
          max="24"
          step="1"
          :value="wb.appearance.panelBlur"
          aria-label="外壳虚化程度"
          @input="wb.updateAppearance({ panelBlur: Number($event.target.value) })"
        />
        <span class="slider-value numeric">{{ wb.appearance.panelBlur }}px</span>
      </div>

      <div class="wallpaper-row">
        <div>
          <p class="group-label wallpaper-label">桌面壁纸</p>
          <p class="tiny wallpaper-tiny">选择本地图片作为桌面背景。完整备份会包含壁纸，主记录备份不包含。</p>
        </div>
        <div class="wallpaper-actions">
          <label class="btn btn-soft btn-sm file-btn" tabindex="0" role="button" aria-label="选择壁纸" @keydown.enter.prevent="bgInput?.click()" @keydown.space.prevent="bgInput?.click()">
            <img :src="asset('assets/icons/upload.svg')" alt="" />
            {{ bgBusy ? '处理中…' : '选择壁纸' }}
            <input ref="bgInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="pickBackground" />
          </label>
          <button v-if="wb.appearance.backgroundImage" class="btn btn-ghost btn-sm" type="button" @click="removeBackground">移除壁纸</button>
        </div>
      </div>

      <div class="actions-row">
        <button class="btn btn-ghost btn-sm" type="button" @click="wb.resetAppearanceToDefault()">恢复默认外观</button>
      </div>
    </section>

    <!-- 工作与目标 -->
    <section v-show="activeSection === 'settings-goals'" id="settings-goals" class="panel glass rim">
      <div class="panel-head"><h2 class="panel-title">工作与生活目标</h2></div>
      <div class="form-grid">
        <label class="field"><span>默认上班时间</span><input v-model="work.onTime" class="input" type="time" /></label>
        <label class="field"><span>默认下班时间</span><input v-model="work.offTime" class="input" type="time" /></label>
        <label class="field"><span>午休开始</span><input v-model="work.breakStart" class="input" type="time" /></label>
        <label class="field"><span>午休结束</span><input v-model="work.breakEnd" class="input" type="time" /></label>
        <label class="field"><span>饮水目标（ml）</span><input v-model.number="work.waterGoal" class="input" type="number" min="250" max="10000" step="1" inputmode="numeric" /></label>
        <label class="field"><span>步数目标</span><input v-model.number="work.stepGoal" class="input" type="number" min="500" max="50000" step="1" inputmode="numeric" /></label>
        <label class="field"><span>默认休息时长（分钟）</span><input v-model.number="work.breakMinutes" class="input" type="number" min="1" max="120" step="1" inputmode="numeric" /></label>
      </div>
      <div class="actions-row">
        <button class="btn btn-primary" type="button" @click="saveWork">保存默认班次与目标</button>
      </div>

      <div class="shift-section">
        <div class="shift-head">
          <div>
            <h3>排班模板</h3>
            <p>适合轮班：保存早班 / 晚班 / 半天，点一下应用到明天或指定日期；支持跨夜班次。</p>
          </div>
          <label class="field shift-date">
            <span>应用到日期</span>
            <input v-model="shiftDate" class="input" type="date" :min="wb.todayStr.value" />
          </label>
        </div>

        <div v-if="wb.state.settings.workTemplates.length" class="shift-list">
          <article v-for="t in wb.state.settings.workTemplates" :key="t.id" class="shift-row">
            <div class="shift-copy">
              <strong>{{ t.name }}</strong>
              <small>{{ t.onTime }}–{{ t.offTime }}{{ t.offTime <= t.onTime ? '（跨夜）' : '' }} · 午休 {{ t.breakStart }}–{{ t.breakEnd }}</small>
            </div>
            <div class="shift-actions">
              <button class="btn btn-soft btn-sm" type="button" @click="applyTomorrow(t)">明天</button>
              <button class="btn btn-soft btn-sm" type="button" @click="applyShift(t)">所选日期</button>
              <button class="btn-icon" type="button" aria-label="编辑班次模板" @click="editShift(t)">
                <img :src="asset('assets/icons/pencil.svg')" alt="" />
              </button>
              <button class="btn-icon is-danger" type="button" aria-label="删除班次模板" @click="wb.deleteWorkTemplate(t.id)">
                <img :src="asset('assets/icons/trash.svg')" alt="" />
              </button>
            </div>
          </article>
        </div>
        <p v-else class="shift-empty">还没有模板。把常用班次存下来，下次一键排班。</p>

        <form class="shift-form" @submit.prevent="saveShiftTemplate">
          <label class="field"><span>模板名称</span><input v-model="shift.name" class="input" maxlength="80" placeholder="早班 / 晚班 / 半天" /></label>
          <label class="field"><span>上班</span><input v-model="shift.onTime" class="input" type="time" /></label>
          <label class="field"><span>下班</span><input v-model="shift.offTime" class="input" type="time" /></label>
          <label class="field"><span>午休开始</span><input v-model="shift.breakStart" class="input" type="time" /></label>
          <label class="field"><span>午休结束</span><input v-model="shift.breakEnd" class="input" type="time" /></label>
          <button class="btn btn-soft" type="submit">{{ editingShiftId ? '更新模板' : '保存为模板' }}</button>
          <button v-if="editingShiftId" class="btn btn-ghost" type="button" @click="resetShiftForm">取消</button>
        </form>

        <div v-if="upcomingSchedule.length" class="shift-upcoming">
          <p class="shift-subtitle">已排班</p>
          <div v-for="entry in upcomingSchedule" :key="entry.date" class="shift-upcoming-row">
            <strong>{{ dateLabel(entry.date) }}</strong>
            <span>{{ entry.onTime }}–{{ entry.offTime }} · 午休 {{ entry.breakStart }}–{{ entry.breakEnd }}</span>
            <button class="btn btn-text btn-sm" type="button" @click="wb.removeWorkSchedule(entry.date)">移除</button>
          </div>
        </div>
      </div>
    </section>

    <!-- AI -->
    <section v-show="activeSection === 'settings-ai'" id="settings-ai" class="panel glass rim">
      <div class="panel-head">
        <h2 class="panel-title">AI 服务连接</h2>
        <span class="badge">{{ agentStatus }}</span>
      </div>
      <p class="tiny">
        常见的任务、记账和生活记录由本地规则处理。启用 AI 后，发送消息、复合解析、任务拆解或日报润色会向所选服务商发送相关内容。
        API Key 以明文保存在本机浏览器存储中；这是实验连接，不适合生产密钥或敏感数据。
      </p>
      <div class="form-grid">
        <label class="field">
          <span>服务商</span>
          <select v-model="agent.provider" class="input">
            <option value="none">本地规则（不连接）</option>
            <option value="deepseek">DeepSeek</option>
            <option value="openai">OpenAI 兼容</option>
            <option value="custom">自定义兼容接口</option>
          </select>
        </label>
        <label class="field">
          <span>API Key</span>
          <input v-model="agent.apiKey" class="input" type="password" maxlength="500" autocomplete="off" spellcheck="false" placeholder="只保存在本机浏览器" />
        </label>
        <label class="field">
          <span>Base URL</span>
          <input v-model="agent.baseUrl" class="input" type="url" maxlength="2000" spellcheck="false" placeholder="如 https://api.openai.com/v1" />
        </label>
        <div class="field">
          <label class="field-label" for="agent-model">模型名称</label>
          <div class="model-input-row">
            <input id="agent-model" v-model="agent.model" class="input" maxlength="200" spellcheck="false" list="agent-model-options" placeholder="如 deepseek-chat" />
            <button class="btn btn-soft btn-sm" type="button" :disabled="probeDisabled" @click="loadAgentModels">
              {{ agentModelsBusy ? '探测中…' : '探测可用模型' }}
            </button>
          </div>
        </div>
      </div>
      <datalist id="agent-model-options">
        <option v-for="model in discoveredModels" :key="model" :value="model">{{ model }}</option>
      </datalist>
      <div class="discovered-models">
        <span class="tiny">{{ discoveredModels.length ? `已探测可用模型（共 ${discoveredModels.length} 个，点击选择）：` : '常用模型快捷填入：' }}</span>
        <button
          v-for="m in (discoveredModels.length ? discoveredModels : COMMON_MODELS)"
          :key="m"
          type="button"
          class="model-chip"
          :class="{ 'is-active': agent.model === m }"
          :aria-pressed="agent.model === m"
          @click="selectModelChip(m)"
        >
          {{ m }}
        </button>
      </div>
      <p v-if="agentModelsReply" class="tiny">{{ agentModelsReply }}</p>
      <label class="ai-auto">
        <input v-model="agent.autoModels" type="checkbox" class="checkbox" />
        <span>保存配置后自动读取模型列表（仅请求 <code>/models</code>，不发送个人数据）</span>
      </label>
      <div class="actions-row">
        <button class="btn btn-primary" type="button" @click="saveAgent">保存配置</button>
        <button class="btn btn-soft" type="button" :disabled="probeDisabled" @click="testAgent">{{ agentTesting ? '测试中…' : '测试连接' }}</button>
        <button class="btn btn-ghost btn-danger-text" type="button" @click="clearAgentKey">清除 API Key</button>
        <button class="btn btn-ghost btn-danger-text" type="button" @click="clearAllAgent">清除全部 AI 配置</button>
      </div>

      <div class="agent-test">
        <p class="tiny">{{ agentEndpoint }}</p>
        <p class="tiny">{{ agentResult }}</p>
      </div>
    </section>

    <!-- 数据 -->
    <section v-show="activeSection === 'settings-data'" id="settings-data" class="panel glass rim">
      <div class="panel-head"><h2 class="panel-title">数据与备份</h2></div>
      <p v-if="wb.storageReadOnly.value" class="tiny">当前存储只读，仅可导出原始主记录。文件可能需要修复或使用较新版本打开。</p>
      <p v-else class="tiny">主记录备份包含任务、账本、习惯和提醒等本机记录。完整备份还包含项目、子步骤、周期规则、预算、账单状态、日报归档、看板布局与外观偏好。两种备份均不包含日报草稿、AI 配置和会话。</p>
      <div class="actions-row">
        <button v-if="!wb.storageReadOnly.value" class="btn btn-soft btn-sm" type="button" @click="wb.exportBackupData({ full: true })">
          <img :src="asset('assets/icons/download.svg')" alt="" />导出完整备份
        </button>
        <button class="btn btn-soft btn-sm" type="button" @click="wb.exportBackupData()">
          <img :src="asset('assets/icons/download.svg')" alt="" />{{ wb.storageReadOnly.value ? '导出原始主记录' : '仅导出主记录' }}
        </button>
        <label class="btn btn-soft btn-sm file-btn" tabindex="0" role="button" aria-label="导入备份" @keydown.enter.prevent="importFile?.click()" @keydown.space.prevent="importFile?.click()">
          <img :src="asset('assets/icons/upload.svg')" alt="" />导入备份
          <input ref="importFile" type="file" accept="application/json" hidden @change="onImport" />
        </label>
        <button class="btn btn-ghost btn-sm btn-danger-text" type="button" @click="clearData">清空本机数据</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* The native time-picker fields also need the sticky nav's clearance when tabbing backwards. */
:global(html:has(.settings-page)) { scroll-padding-top: calc(var(--topbar-clearance) + 54px); }
.panel { min-width: 0; overflow-wrap: anywhere; }
.panel-head { flex-wrap: wrap; gap: var(--s2); margin-bottom: var(--s3); }
.panel-head .badge { flex: 0 0 auto; max-width: 100%; }
.input { min-width: 0; }
.btn { max-width: 100%; white-space: normal; }
.checkbox { flex: 0 0 18px; margin: 0; }
.settings-nav {
  position: sticky; top: var(--topbar-clearance); z-index: 5;
  display: grid; grid-template-columns: repeat(6, minmax(44px, 1fr)); gap: 2px;
  padding: var(--s1); border: 1px solid var(--line); border-radius: var(--radius-card);
  background: var(--surface);
  box-shadow: var(--shadow-sm);
  width: min(100%, 480px); overflow-x: auto;
}
.settings-nav button {
  min-height: 36px; padding: 0 var(--s1); border: 0; border-radius: var(--radius-control);
  background: transparent; color: var(--muted); font-size: var(--text-body); font-weight: 600;
}
.settings-nav button:hover { background: var(--surface-soft); color: var(--ink); }
.settings-nav button[aria-current] { background: var(--brand-pale); color: var(--brand-deep); font-weight: 750; }
.settings-nav button:focus-visible, .segmented button:focus-visible { outline-offset: -2px; }
.identity-row { display: flex; align-items: center; gap: var(--s4); flex-wrap: wrap; margin-bottom: var(--s4); }
.identity-avatar {
  width: 76px; height: 76px; flex: 0 0 76px; border-radius: 22px; overflow: hidden;
  display: grid; place-items: center;
  background: var(--brand-pale); color: var(--brand-deep);
  font-size: 30px; font-weight: 750; border: 1px solid color-mix(in srgb, var(--brand) 22%, var(--line));
  box-shadow: var(--shadow-sm);
}
.identity-avatar.has-image { border-color: var(--line); }
.identity-avatar img { width: 100%; height: 100%; object-fit: cover; }
.identity-avatar-placeholder { width: 32px !important; height: 32px !important; object-fit: contain; opacity: .5; }
.identity-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
.identity-copy strong { font-size: var(--text-lg); font-weight: 750; letter-spacing: -.015em; }
.identity-copy small { font-size: var(--text-meta); color: var(--muted); }
.identity-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
.file-btn { cursor: pointer; }
.identity-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
/* Form fields stop widening past a readable measure: at 1878px three columns gave each input
   ~600px, so a short value sat in a very long box and the label was far from its end. */
.form-grid { max-width: 1180px; gap: var(--s3); }
.form-grid + .tiny, .tiny + .form-grid { margin-top: var(--s3); }
.tiny { font-size: var(--text-sm); color: var(--muted); line-height: 1.7; }
.actions-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 14px; }

.group-label { font-size: var(--text-meta); font-weight: 700; color: var(--ink-soft); margin: 18px 0 9px; }
.preset-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.preset-btn {
  display: flex; align-items: center; gap: 9px;
  min-height: 56px; padding: 8px; border: 1px solid var(--line-strong);
  border-radius: 12px; background: var(--surface); color: var(--ink-soft); font-size: var(--text-sm);
  transition: border-color var(--motion-fast), box-shadow var(--motion-fast), transform var(--motion-fast);
}
.preset-btn:hover { border-color: var(--line-strong); }
.preset-btn.is-active { border-color: var(--brand); color: var(--brand-deep); font-weight: 650; }
.preset-swatch { width: 34px; height: 34px; flex: 0 0 34px; border-radius: 9px; box-shadow: inset 0 0 0 1px rgb(255 255 255 / .35); }

.theme-grid { display: flex; gap: 8px; flex-wrap: wrap; }
.theme-btn {
  display: inline-flex; align-items: center; gap: 7px;
  min-height: 38px; padding: 0 14px; border: 1px solid var(--line); border-radius: var(--radius-control);
  background: var(--surface); color: var(--ink-soft); font-size: var(--text-sm);
}
.theme-btn img { width: 16px; height: 16px; opacity: .68; }
.theme-btn.is-active { border-color: var(--brand); background: var(--brand-pale); color: var(--brand-deep); font-weight: 650; }
.theme-btn.is-active img { opacity: 1; }

.accent-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.accent-dot {
  width: 26px; height: 26px; padding: 0; border-radius: 50%;
  border: 2px solid transparent; background: var(--dot);
  box-shadow: inset 0 0 0 2px var(--surface);
  transition: transform var(--motion-fast) var(--ease-spring), box-shadow var(--motion-fast);
}
.accent-dot:hover { transform: scale(1.12); }
.accent-dot.is-active { border-color: var(--dot); box-shadow: inset 0 0 0 2px var(--surface), 0 0 0 3px color-mix(in srgb, var(--dot) 26%, transparent); }
.accent-name { font-size: var(--text-meta); color: var(--muted); }

.slider-row { display: flex; align-items: center; gap: 12px; }
.slider-value {
  min-width: 52px; text-align: right; font-size: var(--text-sm); font-weight: 650;
  color: var(--ink-soft); font-variant-numeric: tabular-nums;
}
.range {
  flex: 1; min-width: 0; height: 22px; margin: 0;
  -webkit-appearance: none; appearance: none;
  background: transparent; cursor: pointer;
}
.range::-webkit-slider-runnable-track {
  height: 5px; border-radius: 99px;
  background: linear-gradient(90deg,
    color-mix(in srgb, var(--brand) 62%, transparent),
    color-mix(in srgb, var(--brand) 18%, transparent));
}
.range::-moz-range-track {
  height: 5px; border-radius: 99px;
  background: color-mix(in srgb, var(--brand) 34%, transparent);
}
.range::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none;
  width: 18px; height: 18px; margin-top: -6.5px;
  border-radius: 50%; border: 2px solid var(--surface);
  background: var(--brand); box-shadow: var(--shadow-sm);
  transition: transform var(--motion-fast) var(--ease-spring);
}
.range::-moz-range-thumb {
  width: 18px; height: 18px; border-radius: 50%;
  border: 2px solid var(--surface); background: var(--brand);
}
.range:hover::-webkit-slider-thumb { transform: scale(1.12); }

.wallpaper-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--line); }
.wallpaper-label { margin: 0 0 4px; }
.wallpaper-tiny { margin: 0; }
.wallpaper-actions { display: flex; gap: 8px; flex-wrap: wrap; }

.shift-section { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s4); margin-top: var(--s6); padding-top: var(--s5); border-top: 1px solid var(--line); }
.shift-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.shift-head h3 { margin: 0 0 4px; font-size: var(--text-md); font-weight: 700; }
.shift-head p { margin: 0; max-width: 54ch; color: var(--muted); font-size: var(--text-sm); line-height: 1.6; }
.shift-date { min-width: 168px; }
.shift-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s2); }
.shift-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 11px 13px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface-soft); }
.shift-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.shift-copy strong { font-size: var(--text-body); font-weight: 650; }
.shift-copy small { font-size: var(--text-meta); color: var(--muted); }
.shift-actions { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.shift-empty { margin: 0; color: var(--muted); font-size: var(--text-sm); }
.shift-form { display: grid; grid-template-columns: minmax(0, 1.25fr) repeat(4, minmax(0, 1fr)) auto; gap: var(--s2); align-items: end; padding: var(--s3); border: 1px dashed var(--line-strong); border-radius: var(--radius-control); }
.shift-form .btn { align-self: end; }
.shift-upcoming { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; padding-top: 6px; }
.shift-subtitle { margin: 0 0 2px; font-size: var(--text-meta); font-weight: 650; color: var(--muted); }
.shift-upcoming-row { display: flex; align-items: center; gap: 12px; padding: 7px 0; border-bottom: 1px solid var(--line); font-size: var(--text-sm); }
.shift-upcoming-row:last-child { border-bottom: 0; }
.shift-upcoming-row strong { min-width: 76px; font-weight: 650; color: var(--ink-soft); }
.shift-upcoming-row span { flex: 1; color: var(--muted); }

.agent-test { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--line); }
.ai-auto { display: flex; align-items: flex-start; gap: 8px; margin-top: 10px; font-size: var(--text-meta); color: var(--muted); line-height: 1.6; }
.ai-auto .checkbox { margin-top: 2px; }
.ai-auto code { font-size: 0.95em; color: var(--ink-soft); }
.model-input-row { display: flex; gap: var(--s2); align-items: center; flex-wrap: wrap; }
.model-input-row .input { flex: 1 1 196px; }
.discovered-models { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
.model-chip {
  min-height: 32px; max-width: 100%; padding: 0 10px; border-radius: 6px;
  border: 1px solid var(--line); background: var(--surface-soft);
  color: var(--ink-soft); font-size: var(--text-2xs); font-family: var(--font-numeric);
  cursor: pointer; transition: all var(--motion-fast);
}
.model-chip:hover, .model-chip.is-active {
  border-color: var(--brand); background: var(--brand-pale); color: var(--brand-deep); font-weight: 600;
}

.role-cards-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(214px, 100%), 1fr)); gap: var(--s2);
}
.role-setting-card {
  min-height: 48px; text-align: left;
  padding: var(--s2) 10px; border-radius: var(--radius-control);
  border: 1px solid var(--line); background: var(--surface-soft);
  color: var(--ink);
  transition: border-color var(--motion-fast), background-color var(--motion-fast);
}
.role-setting-card:hover { border-color: var(--line-strong); background: var(--surface); }
.role-setting-card.is-active {
  border-color: var(--brand); background: var(--brand-pale);
}
.role-card-top { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2); }
.role-card-top img { width: 16px; height: 16px; opacity: .8; }
.role-card-top strong { font-size: var(--text-body); font-weight: 700; color: var(--ink); }
.role-card-tag {
  margin-left: auto; font-size: var(--text-meta); font-weight: 600; color: var(--muted);
}
.role-setting-card.is-active .role-card-tag { color: var(--brand-deep); }
.role-details { padding-top: var(--s2); }
.role-details summary { cursor: pointer; color: var(--brand-deep); font-size: var(--text-sm); font-weight: 650; line-height: 2.6; }
.role-details > div { padding-block: var(--s2); border-bottom: 1px solid var(--line); }
.role-settings-controls {
  display: flex; flex-wrap: wrap; column-gap: var(--s5); margin-block: var(--s2) var(--s3);
}
.role-inline-check {
  display: inline-flex; align-items: center; gap: var(--s2); min-height: 36px;
  font-size: var(--text-sm); color: var(--ink-soft); cursor: pointer;
}

@container workbench (max-width: 1000px) {
  .identity-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .shift-form { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container workbench (max-width: 640px) {
  .panel { padding: var(--s4); }
  .form-grid { grid-template-columns: minmax(0, 1fr); }
  #settings-goals .form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  #settings-goals .field:last-child { grid-column: 1 / -1; }
  .shift-form { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .shift-form .field:first-child, .shift-form .btn { grid-column: 1 / -1; }
  .shift-row { align-items: flex-start; flex-direction: column; }
  .shift-date { width: 100%; }
  .preset-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .theme-btn { flex: 1 0 auto; padding-inline: var(--s2); }
  .identity-avatar { width: 56px; height: 56px; flex-basis: 56px; border-radius: var(--radius-card); }
  .shift-upcoming-row { flex-wrap: wrap; gap: var(--s2); }
  .shift-upcoming-row span { order: 1; flex-basis: 100%; }
  .shift-upcoming-row button { margin-left: auto; }
}
@container workbench (max-width: 390px) {
  .settings-page .page-head { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .shift-form { grid-template-columns: minmax(0, 1fr); }
  .theme-btn { flex-direction: column; gap: var(--s1); padding: var(--s2) var(--s1); }
  .model-input-row .btn, .actions-row .btn, .wallpaper-actions .btn { flex: 1 1 auto; }
  .role-settings-controls { margin-block: var(--s1) var(--s2); }
}
@container workbench (max-width: 340px) {
  #settings-goals .form-grid { grid-template-columns: minmax(0, 1fr); }
  .shift-actions .btn { padding-inline: var(--s2); }
}
@media (max-width: 860px), (pointer: coarse) {
  :global(html:has(.settings-page)) { scroll-padding-top: calc(var(--topbar-clearance) + 62px); }
  .settings-nav button, .input, .btn, .theme-btn, .segmented button, .role-inline-check,
  .model-chip, .ai-auto, .range { min-height: 44px; }
  .role-details summary { line-height: 44px; }
  .btn-icon, .accent-dot { width: 44px; height: 44px; flex-shrink: 0; }
  .accent-row { gap: var(--s2); }
  .segmented button { padding-inline: var(--s2); }
}
</style>
