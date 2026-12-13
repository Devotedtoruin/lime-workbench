// 响应式全局状态中心（Vue 3 Composition API）
import { reactive, ref, computed, watch, toRaw } from 'vue';
import { useWorkbenchNavigation } from './useWorkbenchNavigation.js';
import { DEFAULT_BLOCKS, layoutItems, readDashboard, sanitizeBlocksLayout, followsRoleLayout } from '../../js/dashboard.js';
import { taskCompletionDay } from '../../js/review.js';
import { displayNameOf, avatarOf, todayKey, monthSummary, pad } from '../../js/core.js';
import { defaultState, parseBackup, MAX_BACKUP_CHARS, validateText, TEXT_LIMITS, COLLECTION_LIMITS } from '../../js/state.js';
import { createStateStore, unavailableStorage, STORAGE_KEY } from '../../js/storage.js';
import { createExtensionStore, EXT_STORAGE_KEY, decodeExtensions } from '../../js/extension-store.js';
import {
  defaultAppearance, loadAppearance, saveAppearance, applyAppearance, resetAppearance, validateAppearance, WIDGET_NAMES, APPEARANCE_STORAGE_KEY
} from '../../js/appearance.js';
import {
  PRESETS, TIMER_PRESETS, makeInterval, makeTimer, makeDaily, makeOnce,
  pauseReminder, resumeReminder, scanDue, advance, progress, humanRemain, chime
} from '../../js/reminders.js';
import { CATEGORIES, parseCommand, normalizeLedgerCategory } from '../../js/command.js';
import { remainingFocus, settleFocus, startFocus, pauseFocus, resetFocus } from '../../js/focus.js';
import { upsertAlert, upsertAlerts, deliverableReminders, ackAlert, snoozeAlert, visibleAlerts, upcomingEntries, removeSourceAlerts } from '../../js/alerts.js';
import { selectTodayTasks, uniqueTaskById } from '../../js/tasks.js';
import { canCompleteFocusTask, completeFocusTask, disarmFocusTasks } from '../../js/focus-task.js';
import { upsertNote, upsertLink, deleteNote, deleteLink, reorderLink } from '../../js/workspace.js';
import { indexLinkMeta, linkMetaKey, defaultLinkMeta, mergeLinkMeta } from '../../js/link-meta.js';
import {
  HABIT_LIMITS, HABIT_ICONS, habitDay, normaliseHabit, checkIn, clearDay, todayProgress
} from '../../js/habits.js';
import { workspaceNameOf } from '../../js/branding.js';
import { INPUT_RULES, inRange } from '../../js/input-rules.js';
import {
  ROLE_IDS, ROLE_PROFILES, ALL_NAV_PAGES, getRoleProfile, getRolePresetLinks,
  planLinkImports, resolveRoleBlocks
} from '../../js/roles.js';

const RAIL_COLLAPSED_KEY = 'lime-rail-collapsed-v2';
const BLOCKS_LAYOUT_KEY = 'lime-blocks-layout-v2';
const STANDUP_DRAFT_KEY = 'lime-standup-draft-v1';
const FOCUS_CHECKPOINT_MS = 30_000;
const MAX_BUNDLE_CHARS = 4 * MAX_BACKUP_CHARS;

export { DEFAULT_BLOCKS };
export { SPORTS } from '../../js/sports.js';

export const PAGE_LABELS = {
  home: '今天',
  todo: '计划',
  projects: '项目进度',
  study: '专注',
  standup: '日报',
  calendar: '日历与提醒',
  bookmarks: '网址导航',
  notes: '知识笔记库',
  toolbox: '职业工具箱',
  ledger: '账本',
  habits: '生活习惯',
  sport: '运动',
  weather: '天气与通勤',
  me: '设置与美化'
};

let singleton = null;

export function useWorkbench() {
  if (singleton) return singleton;

  let localStore;
  try { localStore = window.localStorage; } catch { localStore = unavailableStorage(); }
  const store = createStateStore(localStore);

  const state = reactive(store.initial);
  const appearance = reactive(loadAppearance());
  // Below 45% the glass stops guaranteeing readable text on the saturated presets.
  if (appearance.opacity < 0.45) appearance.opacity = 0.45;
  const storageBlocked = ref(Boolean(store.readError));
  const storageReadOnly = ref(!store.canWrite);
  const replacementRevision = ref(0);
  const nowTick = ref(Date.now());
  const minuteTick = ref(Date.now());
  const navigation = useWorkbenchNavigation();
  const { currentPage, goto } = navigation;
  function syncDocumentTitle() {
    document.title = `${workspaceNameOf(state.settings)} · ${PAGE_LABELS[currentPage.value] || '今天'}`;
  }
  syncDocumentTitle();
  watch([currentPage, () => state.settings.workspaceName], syncDocumentTitle);

  // 侧边栏状态（极简悬浮可折叠岛 + 移动端隐藏式抽屉）
  const railCollapsed = ref(false);
  const breakOpen = ref(false);
  const ledgerDialogOpen = ref(false);
  const editingLedgerRecord = ref(null);
  function openLedgerDialog(record = null) {
    editingLedgerRecord.value = record ? { ...record } : null;
    ledgerDialogOpen.value = true;
  }
  function closeLedgerDialog() {
    ledgerDialogOpen.value = false;
    editingLedgerRecord.value = null;
  }
  try {
    railCollapsed.value = localStore.getItem(RAIL_COLLAPSED_KEY) === 'true';
  } catch { /* ignore */ }

  function toggleRailCollapsed() {
    railCollapsed.value = !railCollapsed.value;
    try { localStore.setItem(RAIL_COLLAPSED_KEY, String(railCollapsed.value)); } catch { /* ignore */ }
  }

  const extensions = createExtensionStore(localStore);
  const extState = reactive({ ...extensions.current });

  const breakMinutes = computed(() => extState.breakMinutes || 5);
  function setBreakMinutes(rawMins, workSettings = null) {
    const mins = Math.round(Number(rawMins) || 0);
    if (!Number.isInteger(mins) || mins < 1 || mins > 120) {
      showToast('休息时长需设置在 1–120 分钟之间');
      return false;
    }
    if (workSettings) Object.assign(state.settings, workSettings);
    if (!persist(workSettings ? state : null, { breakMinutes: mins })) return false;
    if (workSettings) return true;
    showToast(`默认休息时长已设为 ${mins} 分钟`);
    return true;
  }

  // 首页看板布局（顺序与跨列宽度持久化 + 模块显隐同步）
  let layoutCustomized = false;
  function loadSavedBlocks() {
    let saved;
    try { saved = JSON.parse(localStore.getItem(BLOCKS_LAYOUT_KEY)); } catch { /* use the role default */ }
    const layout = readDashboard(saved, extState.roleId);
    layoutCustomized = layout.customized;
    return layout.blocks;
  }
  const blocks = ref(loadSavedBlocks());
  const followsRole = () => !layoutCustomized && followsRoleLayout(blocks.value, extState, appearance.widgets);

  // Stage preferences before any paired data write. Compensate only our own
  // writes, never replacing a newer value saved by another tab.
  function commitDashboard({ layout, customized = true, prefs, previous = new Map() }, commit = () => true) {
    const staged = new Map();
    const remember = key => {
      if (!previous.has(key)) previous.set(key, localStore.getItem(key));
    };
    let committed = false;
    try {
      if (layout) {
        remember(BLOCKS_LAYOUT_KEY);
        const encoded = JSON.stringify({ blocks: layoutItems(layout), customized });
        localStore.setItem(BLOCKS_LAYOUT_KEY, encoded);
        staged.set(BLOCKS_LAYOUT_KEY, encoded);
      }
      if (prefs) {
        remember(APPEARANCE_STORAGE_KEY);
        if (!saveAppearance(prefs, localStore)) throw new Error('外观写入失败');
        staged.set(APPEARANCE_STORAGE_KEY, JSON.stringify(prefs));
      }
      committed = commit();
    } catch {
      showToast('看板布局或外观保存失败，请检查本地存储');
    } finally {
      if (!committed) {
        for (const [key, value] of staged) {
          try {
            if (localStore.getItem(key) !== value) continue;
            if (previous.get(key) === null) localStore.removeItem(key);
            else localStore.setItem(key, previous.get(key));
          } catch { showToast('部分偏好未能恢复，请刷新并核对'); }
        }
      }
    }
    if (!committed) return false;
    if (layout) {
      layoutCustomized = customized;
      blocks.value = layout;
    }
    if (prefs) {
      Object.assign(appearance, prefs);
      syncThemeDOM();
    }
    return true;
  }
  function isBlockVisible(blockOrId) {
    const block = typeof blockOrId === 'string'
      ? blocks.value.find(b => b.id === blockOrId)
      : blockOrId;
    if (!block) return false;
    if (extState.hiddenBlocks.includes(block.id)) return false;
    if (block.core) return true;
    if (block.widget && appearance.widgets?.[block.widget] === false) return false;
    return true;
  }
  const visibleBlocks = computed(() =>
    blocks.value.filter(b => isBlockVisible(b))
  );
  function moveBlock(blockId, delta) {
    const list = [...blocks.value];
    const visible = visibleBlocks.value;
    const pos = visible.findIndex(b => b.id === blockId);
    if (pos < 0 || !visible[pos + delta]) return;
    const idx = list.indexOf(visible[pos]);
    const target = list.indexOf(visible[pos + delta]);
    [list[idx], list[target]] = [list[target], list[idx]];
    return commitDashboard({ layout: list });
  }
  function setBlockSpan(blockId, span) {
    const validSpan = [4, 6, 8, 12].includes(Number(span)) ? Number(span) : 4;
    const layout = blocks.value.map(b => b.id === blockId ? { ...b, span: validSpan } : b);
    return commitDashboard({ layout });
  }
  function toggleBlockVisible(blockId) {
    const block = blocks.value.find(b => b.id === blockId);
    if (!block) return;
    const currentlyVisible = isBlockVisible(block);
    const hiddenBlocks = currentlyVisible
      ? [...extState.hiddenBlocks, block.id]
      : extState.hiddenBlocks.filter(id => id !== block.id);
    const prefs = !currentlyVisible && block.widget && appearance.widgets?.[block.widget] === false
      ? { ...toRaw(appearance), widgets: { ...appearance.widgets, [block.widget]: true } } : null;
    return commitDashboard({ layout: blocks.value, prefs }, () => persist(null, { hiddenBlocks }));
  }
  function resetBlocksLayout() {
    const { blocks: layout, hiddenBlocks } = resolveRoleBlocks(extState.roleId, DEFAULT_BLOCKS);
    const prefs = { ...toRaw(appearance), widgets: Object.fromEntries(WIDGET_NAMES.map(name => [name, true])) };
    const saved = commitDashboard({ layout, customized: false, prefs }, () => persist(null, { hiddenBlocks }));
    if (saved) showToast(`已恢复「${currentRole.value.name}」默认看板布局`);
    return saved;
  }

  // 多职业身份角色、模块映射与常用网站预设包
  const currentRole = computed(() => getRoleProfile(extState.roleId));
  const visibleNavPages = computed(() => {
    if (extState.showAllModules) return ALL_NAV_PAGES;
    return currentRole.value.navPages;
  });

  // Presets remain available in the catalog without writing to a fresh or cleared store.
  function stageWebsitePresets(candidates) {
    const list = planLinkImports(state.links || [], candidates);
    let added = 0;
    for (const link of list) {
      if (state.links.length >= COLLECTION_LIMITS.links) break;
      try {
        state.links = upsertLink(state.links, { ...link, id: nextLinkId() });
        added++;
      } catch { /* skip invalid entry */ }
    }
    return added;
  }

  function importWebsitePresets(candidates, { silent = false } = {}) {
    const indexed = linkIndex.value;
    const added = stageWebsitePresets(candidates);
    const patch = indexed === extState.linkMeta ? null : { linkMeta: indexed };
    if (added && !persist(state, patch, { checkRelated: true })) return 0;
    if (!silent) showToast(added ? `已导入 ${added} 个常用网站` : '常用链接已达上限或没有新网站');
    return added;
  }

  function applyRoleFrame(roleId, { applyLayout = followsRole(), seedLinks = false, silent = false } = {}) {
    const profile = getRoleProfile(roleId);
    const resolved = applyLayout && resolveRoleBlocks(profile.id, DEFAULT_BLOCKS);
    let imported = 0;
    const patch = { roleId: profile.id, roleChosen: true, roleLinksSeeded: seedLinks || extState.roleLinksSeeded };
    if (resolved) patch.hiddenBlocks = resolved.hiddenBlocks;
    const layout = resolved ? resolved.blocks : !layoutCustomized && profile.id !== extState.roleId ? blocks.value : null;
    const saved = commitDashboard({ layout, customized: !resolved }, () => {
      if (seedLinks) {
        const indexed = linkIndex.value;
        imported = stageWebsitePresets(getRolePresetLinks(profile.id));
        if (imported && indexed !== extState.linkMeta) patch.linkMeta = indexed;
      }
      return persist(imported ? state : null, patch);
    });
    if (!saved) return false;

    if (!extState.showAllModules && !profile.navPages.includes(currentPage.value)) {
      goto('home');
    }

    if (!silent) {
      const suffix = imported > 0 ? `，并自动记录 ${imported} 个常用网站` : '';
      showToast(`已切换至「${profile.name}」工作台视图${suffix}`);
    }
    return true;
  }

  function dismissRolePrompt() {
    return persist(null, { roleChosen: true });
  }

  function toggleShowAllModules() {
    if (!persist(null, { showAllModules: !extState.showAllModules })) return;
    showToast(extState.showAllModules ? '已展开全部侧栏功能模块' : `已按「${currentRole.value.name}」聚焦常用模块`);
  }

  // 跨页快捷预填状态与日报草稿持久化
  const prefillState = reactive({ sport: null, water: null, steps: null, reminder: null, todo: null, ledger: null, note: null, link: null, kind: '' });
  // A lazy view may never mount. Expire its payload at the next committed
  // navigation, before the new destination receives its own prefill.
  watch(navigation.navigationRevision, () => {
    if (prefillState.kind) consumePrefill(prefillState.kind);
  }, { flush: 'sync' });
  function consumePrefill(page) {
    const data = prefillState[page];
    prefillState[page] = null;
    if (prefillState.kind === page) prefillState.kind = '';
    return data;
  }
  function loadStandupDraft() {
    try {
      const parsed = JSON.parse(localStore.getItem(STANDUP_DRAFT_KEY) || '{}');
      return {
        blockers: typeof parsed.blockers === 'string' ? parsed.blockers : '',
        highlights: typeof parsed.highlights === 'string' ? parsed.highlights : ''
      };
    } catch {
      return { blockers: '', highlights: '' };
    }
  }
  const standupDraft = reactive(loadStandupDraft());
  watch(standupDraft, val => {
    try {
      if (!val.blockers && !val.highlights) {
        localStore.removeItem(STANDUP_DRAFT_KEY);
        return;
      }
      // Preserve the full text, including accepted AI suggestions beyond the typing limits.
      localStore.setItem(STANDUP_DRAFT_KEY, JSON.stringify({ blockers: val.blockers, highlights: val.highlights }));
    } catch { showToast('日报草稿未能保存，请先复制内容'); }
  }, { deep: true });

  // 通用剪贴板复制工具
  async function copyText(text) {
    const content = String(text ?? '');
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
        showToast('已复制到剪贴板');
        return true;
      }
    } catch { /* fallback below */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = content;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      try {
        ta.select();
        if (!document.execCommand('copy')) throw new Error('Copy was rejected');
      } finally { ta.remove(); }
      showToast('已复制到剪贴板');
      return true;
    } catch {
      showToast('复制失败，请手动选择复制');
      return false;
    }
  }

  // 全局非阻塞确认弹层（替代原生 window.confirm）
  const confirmState = reactive({
    open: false,
    title: '请确认操作',
    message: '',
    confirmText: '确认',
    cancelText: '取消',
    danger: false,
    onConfirm: null
  });
  function askConfirm({ title = '请确认操作', message = '', confirmText = '确认', cancelText = '取消', danger = false, onConfirm = null } = {}) {
    confirmState.title = title;
    confirmState.message = message;
    confirmState.confirmText = confirmText;
    confirmState.cancelText = cancelText;
    confirmState.danger = Boolean(danger);
    confirmState.onConfirm = onConfirm;
    confirmState.open = true;
  }
  function closeConfirm() {
    confirmState.open = false;
    confirmState.onConfirm = null;
  }
  function acceptConfirm() {
    const fn = confirmState.onConfirm;
    closeConfirm();
    if (typeof fn === 'function') fn();
  }

  // Toast 与 Undo
  const toastMessage = ref('');
  const toastVisible = ref(false);
  let toastTimer = null;
  let toastRevision = 0;
  function showToast(msg) {
    toastRevision++;
    toastMessage.value = msg;
    toastVisible.value = true;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastVisible.value = false; }, 2200);
  }

  const undoMessage = ref('');
  const undoVisible = ref(false);
  let pendingUndoFn = null;
  let undoTimer = null;
  function showUndo(msg, fn) {
    undoMessage.value = msg;
    pendingUndoFn = fn;
    undoVisible.value = true;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(cancelUndo, 6500);
  }
  function cancelUndo() {
    pendingUndoFn = null;
    undoVisible.value = false;
    clearTimeout(undoTimer);
  }
  function triggerUndo() {
    const undo = pendingUndoFn;
    cancelUndo();
    undo?.();
  }

  function restoreRow(list, index, row) {
    if (list.some(item => item.id === row.id)) return false;
    list.splice(Math.min(index, list.length), 0, row);
    return true;
  }

  // Main changes are optimistic; extensions are staged and adopted only after both writes.
  let retryBackgroundAt = 0;
  let mainQuotaBlocked = false;
  function save() {
    return persist(state);
  }
  function persist(candidate, patch = null, { replacement = false, reset = false, checkRelated = false, requireExtensions = false } = {}) {
    try {
      if (!replacement && store.readError) throw store.readError;
      // A missing patch can itself be stale (e.g. a different tab just enabled recurrence).
      if ((checkRelated || requireExtensions) && !patch) {
        extensions.assertUnchanged();
        if (requireExtensions && extensions.blocked) throw new Error('关联的扩展记录无法读取，已保留原数据');
      }
      if (checkRelated && !candidate) store.assertUnchanged();
      const writeMain = () => {
        if (!candidate) return;
        if (replacement) return store.writeReplacement(candidate);
        if (candidate.settings.logoMode === 'custom') candidate.settings.logoMode = 'default';
        store.write(toRaw(candidate));
      };
      if (patch || reset) {
        extensions.write(patch, writeMain, reset);
        Object.assign(extState, extensions.current);
      } else {
        writeMain();
      }
      if (replacement) {
        cancelUndo();
        Object.assign(state, candidate);
        replacementRevision.value++;
      }
      if (candidate) mainQuotaBlocked = false;
      if (!mainQuotaBlocked) {
        retryBackgroundAt = 0;
        storageBlocked.value = false;
        storageReadOnly.value = false;
      }
      return true;
    } catch (error) {
      if ((candidate && !replacement) || error?.code === 'STORAGE_CONFLICT') Object.assign(state, store.rollback());
      if (error?.code === 'STORAGE_CONFLICT' || store.readError) cancelUndo();
      if (patch || reset || error?.code === 'STORAGE_CONFLICT') refreshExtensions();
      const quota = ['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED'].includes(error?.name);
      if (quota && candidate) {
        mainQuotaBlocked = true;
        retryBackgroundAt = Date.now() + FOCUS_CHECKPOINT_MS;
      }
      if (!store.canWrite || quota) storageBlocked.value = true;
      storageReadOnly.value = !store.canWrite;
      const message = String(error?.message || '');
      if (quota) showToast('保存失败：本地存储空间不足，请先导出并清理记录');
      else if (message.startsWith('Invalid backup:')) showToast('数据超出可保存上限或格式异常，请先导出并清理记录');
      else showToast(message || '保存失败：本地存储空间不足或受限');
      return false;
    }
  }

  function refreshExtensions() {
    try { extensions.refresh(); } catch { showToast('无法同步扩展记录，请检查本地存储'); }
    Object.assign(extState, extensions.current);
    if (extensions.blocked && store.canWrite) showToast('扩展记录无法读取，已保留原数据，主记录仍可用');
  }

  // Another tab is the writer: adopt its record instead of keeping a stale snapshot, which
  // otherwise turns the next local save into a STORAGE_CONFLICT and discards the local action.
  function refreshFromStorage() {
    try {
      const latest = store.refresh({ onlyChanged: true });
      if (store.readError) {
        storageBlocked.value = true;
        return;
      }
      if (!latest) return;
      cancelUndo();
      Object.assign(state, latest);
      mainQuotaBlocked = false;
      storageBlocked.value = false;
    } catch { storageBlocked.value = true; }
    finally { storageReadOnly.value = !store.canWrite; }
  }
  window.addEventListener('storage', event => {
    if (event.storageArea && event.storageArea !== localStore) return;
    if (event.key === STORAGE_KEY || event.key === null) refreshFromStorage();
    if (event.key === EXT_STORAGE_KEY || event.key === null) refreshExtensions();
    if (event.key === BLOCKS_LAYOUT_KEY || event.key === EXT_STORAGE_KEY || event.key === null) blocks.value = loadSavedBlocks();
    if (event.key === APPEARANCE_STORAGE_KEY || event.key === null) {
      Object.assign(appearance, loadAppearance(localStore));
      appearance.opacity = Math.max(0.45, appearance.opacity);
      syncThemeDOM();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshFromStorage();
      refreshExtensions();
    }
    checkpointFocus(Date.now(), true);
  });
  window.addEventListener('pagehide', () => checkpointFocus(Date.now(), true));

  // 主题与外观同步
  function syncThemeDOM() {
    const theme = appearance.theme;
    const dark = theme === 'dark' || (theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : '';
    // applyAppearance() stamps data-preset on <body> as well; without the matching theme
    // attribute the body-level light scene tokens win over the dark ones for every child.
    document.body.dataset.theme = dark ? 'dark' : '';
    // The bar colour used to be written here as a literal pair, which drifted from base.css and
    // only refreshed the first meta tag. applyAppearance() now owns that write.
    applyAppearance(toRaw(appearance));
  }

  function updateAppearance(patch) {
    if (patch.opacity !== undefined) {
      patch = { ...patch, opacity: Math.max(0.45, Number(patch.opacity) || 0.45) };
    }
    const next = { ...toRaw(appearance), ...patch, motion: 'system' };
    if (!saveAppearance(next)) {
      showToast('外观保存失败，请检查存储空间或恢复默认外观');
      return false;
    }
    Object.assign(appearance, next);
    syncThemeDOM();
    return true;
  }

  function toggleDarkTheme() {
    const isDark = document.documentElement.dataset.theme === 'dark';
    const next = isDark ? 'light' : 'dark';
    if (!updateAppearance({ theme: next })) return;
    try { localStore.setItem('lime-theme', next); } catch { /* ignore */ }
  }

  function resetAppearanceToDefault() {
    if (!resetAppearance()) {
      showToast('默认外观保存失败，请检查本地存储');
      return false;
    }
    Object.assign(appearance, defaultAppearance());
    syncThemeDOM();
  }

  // 个人形象计算属性（彻底废除独立 Logo，统一展示个人头像 + 昵称 + 工作台名称）
  const workspaceName = computed(() => workspaceNameOf(state.settings));
  const userDisplayName = computed(() => displayNameOf(state.settings));
  const userAvatar = computed(() => avatarOf(state.settings));

  // 日期与统计计算属性（按分钟级更新，避免每秒触发全量图表与列表重算）
  const nowDate = computed(() => new Date(minuteTick.value));
  const todayStr = computed(() => todayKey(nowDate.value));
  const todayDate = computed(() => new Date(`${todayStr.value}T12:00:00`));

  const greetingText = computed(() => {
    const h = nowDate.value.getHours();
    const prefix = h < 12 ? '早上好' : h < 18 ? '下午好' : '晚上好';
    return state.settings.displayName?.trim() ? `${prefix}，${userDisplayName.value}` : prefix;
  });

  const formattedDate = computed(() =>
    nowDate.value.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })
  );

  const openTodayTasks = computed(() => selectTodayTasks(state.todos, todayStr.value));
  const overdueCount = computed(() => openTodayTasks.value.filter(t => t.date && t.date < todayStr.value).length);

  const waterTodayMl = computed(() =>
    (state.water[todayStr.value] || []).reduce((sum, item) => sum + Number(item.ml || 0), 0)
  );
  const waterPercent = computed(() =>
    state.settings.waterGoal ? Math.min(100, Math.round((waterTodayMl.value / state.settings.waterGoal) * 100)) : 0
  );

  const stepsToday = computed(() => state.steps[todayStr.value] || 0);
  const stepsPercent = computed(() =>
    state.settings.stepGoal ? Math.min(100, Math.round((stepsToday.value / state.settings.stepGoal) * 100)) : 0
  );

  const liveCredits = computed(() => state.focus.running ? settleFocus(state.focus, nowTick.value).dayCredits : {});
  function studySecondsOn(day) {
    return (state.study[day] || 0) + (liveCredits.value[day] || 0);
  }
  const studyTodaySeconds = computed(() => studySecondsOn(todayStr.value));
  const studyTodayMinutes = computed(() => Math.floor(studyTodaySeconds.value / 60));
  const studyPercent = computed(() => Math.min(100, Math.round((studyTodaySeconds.value / 3600) * 100)));

  function timeMinutes(value) {
    const [h, m] = String(value || '').split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0;
  }
  function scheduleFor(dateKey) {
    return (state.settings.workSchedule || []).find(item => item.date === dateKey) || null;
  }
  const todaySchedule = computed(() => {
    const today = state.settings.workSchedule || [];
    const nowMinutes = nowDate.value.getHours() * 60 + nowDate.value.getMinutes();
    const yesterday = new Date(nowDate.value);
    yesterday.setDate(yesterday.getDate() - 1);
    const previous = scheduleFor(todayKey(yesterday));
    const current = scheduleFor(todayStr.value);
    // An overnight shift belongs to the date it starts. Early in the morning, yesterday's
    // 22:00–06:00 schedule is still the active shift.
    const usePrevious = !current && previous &&
      timeMinutes(previous.offTime) <= timeMinutes(previous.onTime) &&
      nowMinutes < timeMinutes(previous.onTime);
    const active = current || (usePrevious ? previous : null);
    return active
      ? { ...state.settings, ...active, scheduleOverride: true, scheduleSource: current ? 'today' : 'previous' }
      : { ...state.settings, scheduleOverride: false, scheduleSource: 'default' };
  });

  function setClockMinutes(date, totalMins) {
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    date.setHours(h, m, 0, 0);
    return date;
  }

  function shiftMetrics(settings, now, source = 'default') {
    const on = timeMinutes(settings.onTime);
    const off = timeMinutes(settings.offTime);
    const overnight = off <= on;
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    let start;
    let end;
    let active;
    let done;
    let before;
    if (!overnight) {
      start = setClockMinutes(new Date(day), on);
      end = setClockMinutes(new Date(day), off);
      active = now >= start && now < end;
      done = now >= end;
      before = now < start;
    } else {
      const todayOn = setClockMinutes(new Date(day), on);
      const todayOff = setClockMinutes(new Date(day), off);
      const nowMinutes = now.getHours() * 60 + now.getMinutes();
      if (nowMinutes < off) {
        if (source === 'today') {
          start = todayOn;
          end = new Date(todayOff); end.setDate(end.getDate() + 1);
          active = false;
          before = true;
        } else {
          start = new Date(todayOn); start.setDate(start.getDate() - 1);
          end = todayOff;
          active = true;
        }
      } else if (nowMinutes >= on) {
        start = todayOn;
        end = new Date(todayOff); end.setDate(end.getDate() + 1);
        active = true;
      } else {
        if (source === 'previous') {
          // The night shift already ended; keep the previous shift for the on-duty total.
          start = new Date(todayOn); start.setDate(start.getDate() - 1);
          end = todayOff;
          active = false;
        } else {
          // A night shift scheduled for today has not started yet.
          start = todayOn;
          end = new Date(todayOff); end.setDate(end.getDate() + 1);
          active = false;
          before = true;
        }
      }
      done = !active && !before;
    }
    const rawSpan = Math.max(0, (end - start) / 60000);
    const elapsed = before ? 0 : Math.max(0, Math.min(now, end) - start) / 60000;
    let breakMinutes = 0;
    let totalBreakSpan = 0;
    let inBreak = false;
    const breakOn = timeMinutes(settings.breakStart);
    const breakOff = timeMinutes(settings.breakEnd);
    if (settings.breakStart && settings.breakEnd && breakOn !== breakOff) {
      const breakStart = setClockMinutes(new Date(start), breakOn);
      if (breakOn < on) breakStart.setDate(breakStart.getDate() + 1);
      const breakEnd = setClockMinutes(new Date(breakStart), breakOff);
      if (breakEnd <= breakStart) breakEnd.setDate(breakEnd.getDate() + 1);
      totalBreakSpan = Math.max(0, (Math.min(end, breakEnd) - Math.max(start, breakStart)) / 60000);
      breakMinutes = Math.max(0, (Math.min(now, end, breakEnd) - Math.max(start, breakStart)) / 60000);
      if (before) breakMinutes = 0;
      inBreak = active && now >= breakStart && now < breakEnd;
    }
    const netTotal = Math.max(1, rawSpan - totalBreakSpan);
    const worked = Math.max(0, Math.round(Math.min(rawSpan, elapsed) - Math.min(breakMinutes, elapsed)));
    const percent = rawSpan > 0 ? Math.max(0, Math.min(100, Math.round((worked / netTotal) * 100))) : 0;
    const remaining = Math.max(0, Math.floor((end - now) / 1000));
    return {
      start, end, active, done, before, inBreak, total: netTotal, worked, percent, remaining,
      overnight,
      range: `${settings.onTime}–${settings.offTime}${overnight ? '（跨夜）' : ''}`,
      clock: remaining >= 3600
        ? `${Math.floor(remaining / 3600)}:${pad(Math.floor((remaining % 3600) / 60))}:${pad(remaining % 60)}`
        : `${pad(Math.floor(remaining / 60))}:${pad(remaining % 60)}`
    };
  }

  const todayShift = computed(() => shiftMetrics(todaySchedule.value, new Date(nowTick.value), todaySchedule.value.scheduleSource));

  const offWorkStatus = computed(() => {
    const s = todaySchedule.value;
    const now = nowDate.value;
    const isRest = !s.scheduleOverride && s.restDays.includes(now.getDay());
    const metrics = todayShift.value;
    const breakText = s.breakStart && s.breakEnd ? ` · 午休 ${s.breakStart}–${s.breakEnd}` : '';
    if (isRest) {
      return { kicker: '今天休息', value: '好好休息', sub: `默认班次 ${s.onTime}–${s.offTime}`, quiet: true, isRest: true };
    }
    if (metrics.before) {
      return { kicker: '待上班', value: `${s.onTime} 上班`, sub: `今日工作时段 ${metrics.range}${breakText}`, quiet: true };
    }
    if (metrics.done) {
      return { kicker: '已经下班', value: '下班啦', sub: `今日在岗 ${metrics.worked} 分钟${metrics.overnight ? '（跨夜）' : ''}`, quiet: true };
    }
    if (metrics.inBreak) {
      return {
        kicker: '午休时间',
        value: `${s.breakEnd} 复工`,
        sub: `距离下班 ${metrics.clock} · 已在岗 ${metrics.worked} 分钟`,
        quiet: false
      };
    }
    return {
      kicker: '距离下班',
      value: metrics.clock,
      sub: `${metrics.range}${breakText} · 已在岗 ${metrics.worked} 分钟`,
      quiet: false
    };
  });

  const currentMonthSummary = computed(() => monthSummary(state.ledger, todayDate.value));

  const rhythmStats = computed(() => {
    const now = nowDate.value;
    const weekAgo = new Date(now);
    weekAgo.setDate(weekAgo.getDate() - 6);
    const weekAgoKey = todayKey(weekAgo);
    const sportCount = (state.sport || []).filter(r => r.date >= weekAgoKey).length;
    const dailyStudy = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(now);
      d.setDate(d.getDate() - (6 - i));
      return Math.round((state.study[todayKey(d)] || 0) / 60);
    });
    const studyTotalMin = dailyStudy.reduce((a, b) => a + b, 0);
    const doneCount = (state.todos || []).filter(t => {
      const day = taskCompletionDay(t);
      return day >= weekAgoKey && day <= todayStr.value;
    }).length;
    return { sportCount, studyTotalMin, doneCount, dailyStudy };
  });

  // Keep the high-water mark even while a removed row is waiting for undo. Imported
  // templates can also have string IDs; never let one of those turn a new ID into NaN.
  let lastId = 0;
  function nextId() {
    const raw = toRaw(state);
    const records = [raw.todos, raw.ledger, raw.sport, raw.habits, raw.notes, raw.links, raw.settings.ledgerTemplates,
      raw.settings.workTemplates, raw.settings.workSchedule];
    let id = Math.max(Date.now(), lastId + 1);
    while (records.some(list => list?.some(row => Number(row.id) === id)) || raw.ledger.some(row => Number(row.templateId) === id)) id++;
    return (lastId = id);
  }

  let lastReminderId = 0;
  function uniqueReminderId(prefix) {
    lastReminderId = Math.max(lastReminderId + 1, Date.now());
    const base = `${prefix}-${lastReminderId}`;
    let id = base, idx = 1;
    while (state.reminders.some(r => r.id === id) || state.pendingAlerts.some(a => a.sourceId === id)) {
      id = `${base}-${idx++}`;
    }
    return id;
  }

  // 任务操作
  // Main-only imports can leave companion data for a task that is no longer in the list.
  function nextTaskId() {
    const maps = [extState.subtasks, extState.recurrence, extState.monthlyAnchors, extState.successors];
    const successors = new Set(Object.values(toRaw(extState.successors)));
    let id = nextId();
    while (successors.has(id) || maps.some(map => Object.hasOwn(map, id))) id = nextId();
    return id;
  }

  function taskForEdit(id) {
    const task = uniqueTaskById(state.todos, Number(id));
    if (!task) showToast('任务不存在或编号重复，请先核对记录');
    return task;
  }

  function syncTaskReminder(task) {
    const removed = state.reminders.filter(r => r.taskId === task.id);
    const previous = removed[0];
    const sameTime = previous && !task.done && previous.date === task.date && previous.time === task.time;
    if (removed.length) {
      const sources = new Set(removed.map(r => r.id));
      if (sameTime) sources.delete(previous.id);
      if (sources.size) state.pendingAlerts = state.pendingAlerts.filter(a => a.sourceKind !== 'reminder' || !sources.has(a.sourceId));
      state.reminders = state.reminders.filter(r => r.taskId !== task.id);
    }
    if (task.done || !task.date || !task.time) return '';
    if (state.reminders.length >= COLLECTION_LIMITS.reminders) return '任务已保存，但提醒数量已达上限';
    try {
      const label = task.text.slice(0, TEXT_LIMITS.reminderLabel);
      const body = task.text.length > 296 ? task.text : `待办：${task.text}`;
      const reminder = sameTime ? { ...previous, label, text: body } : makeOnce(label, task.date, task.time, body);
      if (!sameTime) reminder.id = uniqueReminderId('task');
      reminder.taskId = task.id;
      state.reminders.push(reminder);
      return '';
    } catch {
      return '任务已保存，但提醒时间已过';
    }
  }

  function addTodo(rawText, opts = {}) {
    const raw = String(rawText || '').trim();
    if (!raw) return null;
    if (state.todos.length >= COLLECTION_LIMITS.todos) {
      showToast('任务数量已达上限');
      return null;
    }
    const parsed = parseCommand(raw, new Date());
    const payload = parsed?.kind === 'todo' ? parsed.payload : {};
    const bucket = opts.bucket || 'today';
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const date = opts.date !== undefined
      ? opts.date
      : (payload.date || (bucket === 'tomorrow' ? todayKey(tomorrow) : bucket === 'anytime' ? '' : todayKey()));
    const time = opts.time !== undefined ? opts.time : (payload.time || '');
    const text = (opts.text || payload.text || raw).slice(0, TEXT_LIMITS.taskText);
    const tag = (opts.tag || '个人计划').slice(0, TEXT_LIMITS.taskTag);
    if (!validateText(text, TEXT_LIMITS.taskText) || !validateText(tag, TEXT_LIMITS.taskTag)) {
      showToast('任务内容或标签格式无效');
      return null;
    }
    const task = {
      id: nextTaskId(),
      text,
      done: false,
      date,
      time: date ? time : '',
      timed: Boolean(date && time),
      priority: opts.priority || 'medium',
      tag
    };
    state.todos.unshift(task);
    const warn = syncTaskReminder(task);
    if (!persist(state, taskExtras(task.id, opts), { checkRelated: true })) return null;
    if (warn) showToast(warn);
    return task;
  }

  function updateTodo(id, patch) {
    const task = taskForEdit(id);
    if (!task) return false;
    const title = (patch.text ?? task.text).trim();
    const tag = (patch.tag ?? task.tag).trim() || '个人计划';
    if (!validateText(title, TEXT_LIMITS.taskText) || !validateText(tag, TEXT_LIMITS.taskTag)) {
      showToast('请检查任务标题与标签');
      return false;
    }
    const nextDate = patch.date !== undefined ? patch.date : task.date;
    const moved = nextDate !== task.date;
    const nextTime = nextDate ? (patch.time !== undefined ? patch.time : task.time) : '';
    if (patch.time && !nextDate) {
      showToast('设置具体时间时需选择日期');
      return false;
    }
    Object.assign(task, {
      text: title,
      date: nextDate,
      time: nextTime,
      timed: Boolean(nextDate && nextTime),
      priority: patch.priority || task.priority,
      tag
    });
    const warn = syncTaskReminder(task);
    if (!persist(state, taskExtras(task.id, patch, moved), { checkRelated: true })) return false;
    if (warn) showToast(warn);
    return true;
  }

  // 子任务清单与周期性任务规则
  function getSubtasks(taskId) {
    const key = String(taskId);
    return Array.isArray(extState.subtasks[key]) ? extState.subtasks[key] : [];
  }
  function cleanSubtasks(items) {
    const used = new Set();
    return items
      .map((item, idx) => {
        let id = item.id || `${Date.now()}-${idx}`;
        while (used.has(String(id))) id = `${id}-${idx}`;
        used.add(String(id));
        return { id, text: String(item.text || '').trim().slice(0, 120), done: Boolean(item.done) };
      })
      .filter(item => item.text.length > 0)
      .slice(0, 20);
  }

  // Stage only changed maps. Keep the original monthly day independently of the visible
  // date, so clamping Jan 31 to Feb 28 does not turn the next occurrence into Mar 28.
  function taskExtras(id, { subtasks, recurrence, anchor }, moved = false) {
    const patch = {};
    const set = (field, value) => {
      if (value === extState[field][id]) return;
      const map = { ...toRaw(extState[field]) };
      if (value === undefined) delete map[id];
      else map[id] = value;
      patch[field] = map;
    };
    if (Array.isArray(subtasks)) {
      const next = cleanSubtasks(subtasks);
      set('subtasks', next.length ? next : undefined);
    }
    if (recurrence !== undefined) {
      const repeat = ['daily', 'weekday', 'weekly', 'monthly'].includes(recurrence);
      set('recurrence', repeat ? recurrence : undefined);
    }
    if (moved || (recurrence !== undefined && recurrence !== 'monthly')) set('monthlyAnchors', undefined);
    else if (anchor) set('monthlyAnchors', anchor);
    return Object.keys(patch).length ? patch : null;
  }
  function setSubtasks(taskId, items) {
    const task = taskForEdit(taskId);
    if (!task || !Array.isArray(items)) return false;
    const patch = taskExtras(task.id, { subtasks: items });
    return !patch || persist(null, patch, { checkRelated: true });
  }
  function addSubtask(taskId, rawText) {
    const text = String(rawText || '').trim().slice(0, 120);
    if (!text) return false;
    const current = getSubtasks(taskId);
    if (current.length >= 20) {
      showToast('单个任务最多添加 20 项子步骤');
      return false;
    }
    return setSubtasks(taskId, [...current, { text, done: false }]);
  }
  function toggleSubtask(taskId, subId) {
    const current = getSubtasks(taskId);
    const updated = current.map(s => String(s.id) === String(subId) ? { ...s, done: !s.done } : s);
    return setSubtasks(taskId, updated);
  }
  function removeSubtask(taskId, subId) {
    const current = getSubtasks(taskId);
    return setSubtasks(taskId, current.filter(s => String(s.id) !== String(subId)));
  }

  const RECURRENCE_LABELS = {
    none: '不重复',
    daily: '每天',
    weekday: '每个工作日',
    weekly: '每周',
    monthly: '每月'
  };
  function getTaskRecurrence(taskId) {
    const freq = extState.recurrence[String(taskId)];
    return ['daily', 'weekday', 'weekly', 'monthly'].includes(freq) ? freq : 'none';
  }
  function setTaskRecurrence(taskId, freq) {
    const task = taskForEdit(taskId);
    if (!task) return false;
    const patch = taskExtras(task.id, { recurrence: freq });
    return !patch || persist(null, patch, { checkRelated: true });
  }
  function computeNextRecurrenceDate(baseDateStr, freq, anchor) {
    const base = /^\d{4}-\d{2}-\d{2}$/.test(String(baseDateStr))
      ? new Date(`${baseDateStr}T09:00:00`)
      : new Date(nowDate.value);
    const next = new Date(base);
    if (freq === 'daily') {
      next.setDate(next.getDate() + 1);
    } else if (freq === 'weekday') {
      do {
        next.setDate(next.getDate() + 1);
      } while (next.getDay() === 0 || next.getDay() === 6);
    } else if (freq === 'weekly') {
      next.setDate(next.getDate() + 7);
    } else if (freq === 'monthly') {
      next.setMonth(next.getMonth() + 1, 1);
      const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
      next.setDate(Math.min(anchor ?? base.getDate(), last));
    }
    return todayKey(next);
  }

  // 四象限优先级矩阵映射与跨象限拖拽同步
  function tomorrowDateStr() {
    const d = new Date(nowDate.value);
    d.setDate(d.getDate() + 1);
    return todayKey(d);
  }
  function quadrantOfTask(task) {
    const isImportant = task.priority === 'high';
    const isUrgent = Boolean(task.date && task.date <= todayStr.value);
    if (isImportant && isUrgent) return 'q1';       // 重要且紧急
    if (isImportant && !isUrgent) return 'q2';      // 重要不紧急
    if (!isImportant && isUrgent) return 'q3';      // 紧急不重要
    return 'q4';                                    // 不重要不紧急
  }
  const matrixQuadrants = computed(() => {
    const open = state.todos.filter(t => !t.done);
    const buckets = { q1: [], q2: [], q3: [], q4: [] };
    for (const task of open) {
      buckets[quadrantOfTask(task)].push(task);
    }
    return buckets;
  });
  function moveTaskToQuadrant(taskId, quadrantId) {
    const task = state.todos.find(t => String(t.id) === String(taskId));
    if (!task) return false;
    const today = todayStr.value;
    const tomorrow = tomorrowDateStr();
    const futureDate = task.date && task.date > today ? task.date : tomorrow;
    const patch = {};
    if (quadrantId === 'q1') {
      patch.priority = 'high';
      patch.date = task.date && task.date <= today ? task.date : today;
    } else if (quadrantId === 'q2') {
      patch.priority = 'high';
      patch.date = futureDate;
    } else if (quadrantId === 'q3') {
      patch.priority = 'medium';
      patch.date = task.date && task.date <= today ? task.date : today;
    } else if (quadrantId === 'q4') {
      patch.priority = 'low';
      patch.date = task.date && task.date > today ? task.date : '';
    } else {
      return false;
    }
    const ok = updateTodo(task.id, patch);
    if (ok) {
      const names = {
        q1: '重要且紧急（今日高优）',
        q2: '重要不紧急（排期高优）',
        q3: '紧急不重要（今日中优）',
        q4: '不重要不紧急（稍后低优）'
      };
      showToast(`已移至「${names[quadrantId]}」`);
    }
    return ok;
  }

  function toggleTodo(id) {
    const task = taskForEdit(id);
    if (!task) return false;
    task.done = !task.done;
    if (task.done) task.completedAt = Date.now();
    else delete task.completedAt;
    const warning = syncTaskReminder(task);
    if (task.done) return finishTask(task);
    if (!save()) return false;
    if (warning) showToast(warning);
    return true;
  }

  function disarm(ids) {
    const { focus, pendingAlerts } = disarmFocusTasks(state, ids);
    state.focus = focus;
    state.pendingAlerts = pendingAlerts;
  }

  // Checkbox and focus notification share a single commit and recurrence path.
  function finishTask(task, message = '') {
    disarm([task.id]);
    const recurrence = getTaskRecurrence(task.id);
    let patch = null;
    if (recurrence !== 'none') {
      const base = task.date || todayStr.value;
      const saved = extState.monthlyAnchors[task.id];
      const anchor = Number.isInteger(saved) && saved >= 1 && saved <= 31 ? saved : Number(base.slice(-2));
      const date = computeNextRecurrenceDate(base, recurrence, anchor);
      // Completing a reopened occurrence must not create a second successor. Titles are not IDs.
      const exists = uniqueTaskById(state.todos, extState.successors[task.id]);
      if (!exists && state.todos.length >= COLLECTION_LIMITS.todos) {
        message = '任务已完成，但列表已满，未创建下一周期';
      } else if (!exists) {
        const next = { id: nextTaskId(), text: task.text, done: false, date,
          time: task.time || '', timed: Boolean(task.time), priority: task.priority, tag: task.tag };
        state.todos.unshift(next);
        const subtasks = getSubtasks(task.id).map(item => ({ ...item, done: false }));
        patch = taskExtras(next.id, { recurrence, subtasks, anchor: recurrence === 'monthly' ? anchor : undefined });
        patch.successors = { ...toRaw(extState.successors), [task.id]: next.id };
        message = syncTaskReminder(next) || `已完成，并自动排入下一周期（${date}）`;
      }
    }
    if (!persist(state, patch, { checkRelated: true })) return false;
    if (message) showToast(message);
    return true;
  }

  function deleteTodo(id) {
    const idx = state.todos.findIndex(t => String(t.id) === String(id));
    if (idx < 0) return false;
    return removeTasks((_, index) => index === idx, `已删除任务「${state.todos[idx].text}」`);
  }

  function clearCompletedTodos() {
    return removeTasks(task => task.done);
  }

  function removeTasks(matches, message) {
    const removed = [];
    const kept = state.todos.filter((task, index) => {
      if (!matches(task, index)) return true;
      removed.push({ index, task });
      return false;
    });
    if (!removed.length) {
      showToast('没有可清理的已完成任务');
      return false;
    }
    const ids = new Set(removed.map(({ task }) => task.id));
    if (ids.size !== removed.length || kept.some(task => ids.has(task.id))) {
      showToast('存在编号重复的任务，未删除，请先核对记录');
      return false;
    }
    state.todos = kept;
    const linked = state.reminders.filter(r => ids.has(r.taskId));
    const sources = new Set(linked.map(r => r.id));
    const alerts = new Map(state.pendingAlerts.filter(a => a.sourceKind === 'reminder' && sources.has(a.sourceId))
      .map(a => [a.sourceId, a]));
    state.reminders = state.reminders.filter(r => !ids.has(r.taskId));
    state.pendingAlerts = state.pendingAlerts.filter(a => a.sourceKind !== 'reminder' || !sources.has(a.sourceId));
    disarm(ids);
    const patch = {}, extras = {};
    for (const key of ['subtasks', 'recurrence', 'monthlyAnchors', 'successors']) {
      const map = toRaw(extState[key]);
      for (const id of ids) {
        if (!Object.hasOwn(map, id)) continue;
        (extras[key] ??= {})[id] = map[id];
        patch[key] ??= { ...map };
        delete patch[key][id];
      }
    }
    const changed = Object.keys(patch).length > 0;
    if (!persist(state, changed ? patch : null, { checkRelated: true })) return false;
    showUndo(message || `已清理 ${removed.length} 项已完成任务`, () => {
      const present = new Set(state.todos.map(t => t.id));
      const restored = new Set();
      for (const { index, task } of removed) {
        if (present.has(task.id) || restored.has(task.id)) continue;
        state.todos.splice(Math.min(index, state.todos.length), 0, task);
        restored.add(task.id);
      }
      if (!restored.size) return;
      for (const r of linked) {
        if (restored.has(r.taskId)) restoreReminder(r, alerts.get(r.id));
      }
      const restore = {};
      for (const [key, saved] of Object.entries(extras)) {
        restore[key] = { ...toRaw(extState[key]) };
        for (const id of restored) if (Object.hasOwn(saved, id)) restore[key][id] ??= saved[id];
      }
      if (persist(state, changed ? restore : null, { checkRelated: true })) showToast('已恢复任务');
    });
    return true;
  }

  // 饮水与步数
  function addWater(ml) {
    const amount = Number(ml);
    if (!inRange(amount, INPUT_RULES.water)) {
      showToast('饮水量需为 1–5000 ml 的整数');
      return false;
    }
    const key = todayKey();
    const list = state.water[key] ? [...state.water[key]] : [];
    if (list.length >= COLLECTION_LIMITS.waterPerDay) {
      showToast(`今天最多记录 ${COLLECTION_LIMITS.waterPerDay} 次饮水`);
      return false;
    }
    const totalEntries = Object.values(state.water).reduce((sum, entries) => sum + entries.length, 0);
    if (totalEntries >= COLLECTION_LIMITS.waterTotal) {
      showToast('饮水记录已达总量上限，请先导出并清理');
      return false;
    }
    list.push({ ml: amount, time: Date.now() });
    state.water[key] = list;
    if (!save()) return false;
    return true;
  }

  function undoWater() {
    const key = todayKey();
    const list = state.water[key] || [];
    if (!list.length) {
      showToast('今天还没有可撤销的饮水记录');
      return false;
    }
    list.pop();
    state.water[key] = [...list];
    if (!save()) return false;
    return true;
  }

  function updateSteps(rawSteps) {
    const num = Number(rawSteps);
    if (!Number.isInteger(num) || num < 0 || num > 200000) {
      showToast('请输入 0–200000 的整数步数');
      return false;
    }
    state.steps[todayKey()] = num;
    if (!save()) return false;
    return true;
  }

  // 账本操作与自定义分类
  const allLedgerCategories = computed(() => {
    const custom = Array.isArray(state.settings.ledgerCats) ? state.settings.ledgerCats : [];
    const seen = new Set(CATEGORIES);
    const seenClean = new Set(CATEGORIES.map(c => c.replace(/^[^\s]+\s*/, '').trim()));
    const extras = [];
    for (const c of custom) {
      const clean = String(c || '').replace(/^🏷\s*/, '').trim();
      if (clean && !seen.has(clean) && !seenClean.has(clean)) {
        seen.add(clean);
        seenClean.add(clean);
        extras.push(clean);
      }
    }
    return [...CATEGORIES, ...extras];
  });

  function addLedgerCategory(rawName) {
    const clean = String(rawName || '').replace(/^🏷\s*/, '').trim();
    if (!clean || !validateText(clean, TEXT_LIMITS.ledgerCategoryName)) {
      showToast(`分类名称需在 1–${TEXT_LIMITS.ledgerCategoryName} 字以内`);
      return null;
    }
    const current = Array.isArray(state.settings.ledgerCats) ? [...state.settings.ledgerCats] : [];
    if (current.length >= COLLECTION_LIMITS.ledgerCats) {
      showToast('自定义分类已达上限');
      return null;
    }
    if (
      current.some(c => String(c).replace(/^🏷\s*/, '').trim() === clean) ||
      CATEGORIES.some(c => c.replace(/^[^\s]+\s*/, '').trim() === clean || c === clean)
    ) {
      showToast('该分类已存在');
      return null;
    }
    state.settings.ledgerCats = [...current, clean];
    if (!save()) return null;
    showToast(`已添加分类「${clean}」`);
    return clean;
  }

  function removeLedgerCategory(catLabel) {
    const raw = String(catLabel || '').replace(/^🏷\s*/, '').trim();
    const current = Array.isArray(state.settings.ledgerCats) ? state.settings.ledgerCats : [];
    const exists = current.some(c => c === raw || String(c).replace(/^🏷\s*/, '').trim() === raw);
    if (!exists) return false;
    state.settings.ledgerCats = current.filter(c => c !== raw && String(c).replace(/^🏷\s*/, '').trim() !== raw);
    if (!save()) return false;
    showToast(`已移除自定义分类「${raw}」`);
    return true;
  }

  function addLedgerRecord(record) {
    return persistLedgerRecord(record, null);
  }
  function persistLedgerRecord({ type = 'expense', amount, note = '', cat = CATEGORIES[0], date = todayKey() }, patch, source = {}) {
    if (state.ledger.length >= COLLECTION_LIMITS.ledger) {
      showToast(`账目最多保存 ${COLLECTION_LIMITS.ledger} 条，请先导出并清理`);
      return false;
    }
    const amt = Math.abs(Number(amount) || 0);
    if (!amt || !Number.isFinite(amt) || amt > 1_000_000_000) {
      showToast('请输入有效金额');
      return false;
    }
    const cleanNote = (note || '').trim() || '记一笔';
    if (!validateText(cleanNote, TEXT_LIMITS.ledgerNote)) {
      showToast('备注内容无效');
      return false;
    }
    const when = /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? date : todayKey();
    state.ledger.unshift({
      ...source,
      id: nextId(),
      type: type === 'income' ? 'income' : 'expense',
      amount: amt,
      note: cleanNote,
      cat: normalizeLedgerCategory(cat || CATEGORIES[0]),
      date: when
    });
    return persist(state, patch);
  }

  // Project names, amounts and dates can all collide or change. Only a linked income
  // can release its own paid flag, and only if it is the last such entry.
  function releasePayment(entry) {
    if (!entry.projectId || state.ledger.some(r => r !== entry && r.projectId === entry.projectId)) return null;
    const project = extState.projects.find(p => p.id === entry.projectId);
    if (!project?.paidRecorded) return null;
    return { projects: extState.projects.map(p => p === project
      ? { ...p, paidRecorded: false, paidAt: 0, updatedAt: Date.now() } : p) };
  }

  function updateLedgerRecord(id, { type, amount, note, cat, date }) {
    const item = state.ledger.find(r => String(r.id) === String(id));
    if (!item) return false;
    const amt = Math.abs(Number(amount ?? item.amount) || 0);
    if (!amt || !Number.isFinite(amt) || amt > 1_000_000_000) {
      showToast('请输入有效金额');
      return false;
    }
    const cleanNote = String(note ?? item.note ?? '').trim() || '记一笔';
    if (!validateText(cleanNote, TEXT_LIMITS.ledgerNote)) {
      showToast('备注内容无效');
      return false;
    }
    const when = /^\d{4}-\d{2}-\d{2}$/.test(String(date ?? item.date)) ? String(date ?? item.date) : item.date;
    if (when !== item.date && conflictsWithScheduledEntry(item.templateId, when)) return false;
    Object.assign(item, {
      type: (type ?? item.type) === 'income' ? 'income' : 'expense',
      amount: amt,
      note: cleanNote,
      cat: normalizeLedgerCategory((cat ?? item.cat) || CATEGORIES[0]),
      date: when
    });
    const unlink = item.type !== 'income' && !!item.projectId;
    const patch = unlink ? releasePayment(item) : null;
    if (unlink) delete item.projectId;
    if (!persist(state, patch, { requireExtensions: unlink })) return false;
    showToast('账目已更新');
    return true;
  }

  /* ---------------- 排班与固定记账模板 ---------------- */
  function addWorkTemplate({ name, onTime, offTime, breakStart, breakEnd }) {
    const clean = String(name || '').trim();
    const timeOk = value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value));
    if (!clean || !validateText(clean, TEXT_LIMITS.taskTag)) { showToast('模板名称无效'); return false; }
    if (![onTime, offTime, breakStart, breakEnd].every(timeOk)) { showToast('班次时间格式无效'); return false; }
    if ((state.settings.workTemplates || []).length >= COLLECTION_LIMITS.workTemplates) {
      showToast('班次模板最多保存 20 个'); return false;
    }
    state.settings.workTemplates.unshift({
      id: nextId(), name: clean, onTime, offTime, breakStart, breakEnd
    });
    if (!save()) return false;
    showToast('班次模板已保存');
    return true;
  }

  function updateWorkTemplate(id, { name, onTime, offTime, breakStart, breakEnd }) {
    const item = (state.settings.workTemplates || []).find(t => String(t.id) === String(id));
    if (!item) return false;
    const clean = String(name || '').trim();
    const timeOk = value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value));
    if (!clean || !validateText(clean, TEXT_LIMITS.taskTag) || ![onTime, offTime, breakStart, breakEnd].every(timeOk) ||
        onTime === offTime) {
      showToast('班次模板内容无效'); return false;
    }
    Object.assign(item, { name: clean, onTime, offTime, breakStart, breakEnd });
    if (!save()) return false;
    showToast('班次模板已更新');
    return true;
  }

  function deleteWorkTemplate(id) {
    const list = state.settings.workTemplates || [];
    const idx = list.findIndex(item => String(item.id) === String(id));
    if (idx < 0) return;
    list.splice(idx, 1);
    save();
  }

  function applyWorkSchedule({ date, onTime, offTime, breakStart, breakEnd }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) { showToast('请选择有效日期'); return false; }
    const timeOk = value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value));
    if (![onTime, offTime, breakStart, breakEnd].every(timeOk)) { showToast('班次时间格式无效'); return false; }
    if (offTime === onTime) { showToast('上下班时间不能相同'); return false; }
    const list = state.settings.workSchedule || [];
    const idx = list.findIndex(item => item.date === date);
    const entry = { id: idx >= 0 ? list[idx].id : nextId(), date, onTime, offTime, breakStart, breakEnd };
    if (idx >= 0) list.splice(idx, 1, entry);
    else {
      if (list.length >= COLLECTION_LIMITS.workSchedule) { showToast('排班记录已达上限'); return false; }
      list.push(entry);
    }
    if (!save()) return false;
    showToast(`${date} 的班次已设定`);
    return true;
  }

  function removeWorkSchedule(date) {
    const list = state.settings.workSchedule || [];
    const idx = list.findIndex(item => item.date === date);
    if (idx < 0) return;
    list.splice(idx, 1);
    save();
  }

  function addLedgerTemplate({ name, type = 'expense', amount, cat = CATEGORIES[0], note = '', frequency = 'manual', dayOfMonth = 1, enabled = true, reminderDays = 3 }) {
    const clean = String(name || '').trim();
    const amt = Math.abs(Number(amount) || 0);
    if (!clean || !validateText(clean, TEXT_LIMITS.taskTag)) { showToast('模板名称无效'); return false; }
    if (amt < 0.01 || amt > 1_000_000) { showToast('模板金额需在 0.01–1000000 之间'); return false; }
    if ((state.settings.ledgerTemplates || []).length >= COLLECTION_LIMITS.ledgerTemplates) {
      showToast('固定账目模板最多保存 30 个'); return false;
    }
    state.settings.ledgerTemplates.unshift({
      id: nextId(), name: clean, type: type === 'income' ? 'income' : 'expense', amount: amt,
      cat: normalizeLedgerCategory(cat || CATEGORIES[0]), note: String(note || '').trim() || clean,
      frequency: ['daily', 'weekday', 'monthly', 'manual'].includes(frequency) ? frequency : 'manual',
      dayOfMonth: Math.min(31, Math.max(1, Number(dayOfMonth) || 1)), enabled: Boolean(enabled),
      lastPosted: '', reminderDays: Math.min(30, Math.max(0, Number(reminderDays) || 0))
    });
    if (!saveLedgerTemplate()) return false;
    showToast('固定账目模板已保存');
    return true;
  }

  function updateLedgerTemplate(id, { name, type = 'expense', amount, cat = CATEGORIES[0], note = '', frequency = 'manual', dayOfMonth = 1, enabled = true, reminderDays = 3 }) {
    const item = (state.settings.ledgerTemplates || []).find(t => String(t.id) === String(id));
    if (!item) return false;
    const clean = String(name || '').trim();
    const amt = Math.abs(Number(amount) || 0);
    if (!clean || !validateText(clean, TEXT_LIMITS.taskTag) || amt < 0.01 || amt > 1_000_000) {
      showToast('模板名称或金额无效'); return false;
    }
    Object.assign(item, {
      name: clean, type: type === 'income' ? 'income' : 'expense', amount: amt,
      cat: normalizeLedgerCategory(cat || CATEGORIES[0]), note: String(note || '').trim() || clean,
      frequency: ['daily', 'weekday', 'monthly', 'manual'].includes(frequency) ? frequency : 'manual',
      dayOfMonth: Math.min(31, Math.max(1, Number(dayOfMonth) || 1)), enabled: Boolean(enabled),
      reminderDays: Math.min(30, Math.max(0, Number(reminderDays) || 0))
    });
    if (!saveLedgerTemplate()) return false;
    showToast('固定账目模板已更新');
    return true;
  }

  function toggleLedgerTemplate(id) {
    const item = (state.settings.ledgerTemplates || []).find(t => String(t.id) === String(id));
    if (!item) return false;
    item.enabled = !item.enabled;
    if (!saveLedgerTemplate()) return false;
    showToast(item.enabled ? '已启用固定账目模板' : '已暂停固定账目模板');
    return true;
  }

  function deleteLedgerTemplate(id) {
    const list = state.settings.ledgerTemplates || [];
    const idx = list.findIndex(item => String(item.id) === String(id));
    if (idx < 0) return;
    list.splice(idx, 1);
    save();
  }

  function hasPosted(templateId, date) {
    return state.ledger.some(r => r.date === date && r.templateId != null && String(r.templateId) === String(templateId));
  }

  function conflictsWithScheduledEntry(templateId, date) {
    if (templateId == null) return false;
    const template = state.settings.ledgerTemplates.find(t => String(t.id) === String(templateId));
    if (!['daily', 'weekday'].includes(template?.frequency) || !hasPosted(templateId, date)) return false;
    showToast(`「${template.name}」在 ${date} 已入账，未重复记录`);
    return true;
  }

  function applyLedgerTemplate(template, date = todayKey()) {
    if (!template) return false;
    if (template.frequency === 'monthly') return confirmMonthlyBill(template.id, date);
    if (conflictsWithScheduledEntry(template.id, date)) return false;
    return persistLedgerRecord({
      type: template.type,
      amount: template.amount,
      note: template.note || template.name,
      cat: template.cat,
      date
    }, null, { templateId: template.id });
  }

  function saveLedgerTemplate() {
    stageDailyEntries();
    return save();
  }

  function stageDailyEntries() {
    const now = new Date();
    const date = todayKey(now);
    const weekday = now.getDay() > 0 && now.getDay() < 6;
    let posted = 0, changed = false;
    for (const template of state.settings.ledgerTemplates || []) {
      if (!template.enabled || template.lastPosted === date) continue;
      if (template.frequency !== 'daily' && !(weekday && template.frequency === 'weekday')) continue;
      if (hasPosted(template.id, date)) { template.lastPosted = date; changed = true; continue; }
      if (state.ledger.length >= COLLECTION_LIMITS.ledger) break;
      state.ledger.unshift({
        id: nextId(), templateId: template.id, type: template.type, amount: template.amount,
        note: template.note || template.name, cat: template.cat, date
      });
      template.lastPosted = date;
      posted += 1;
    }
    return { posted, changed };
  }

  function autoPostLedgerTemplates(silent = false) {
    if (!store.canWrite) return 0;
    const { posted, changed } = stageDailyEntries();
    if ((posted || changed) && !save()) return 0;
    if (posted && !silent) showToast(`已自动记录 ${posted} 笔固定账目`);
    return posted;
  }

  // 每月固定支出与订阅预设
  const SUBSCRIPTION_PRESETS = [
    { name: '房租与物业', amount: 2800, type: 'expense', cat: '🏠 居住', frequency: 'monthly', dayOfMonth: 1, reminderDays: 3, note: '每月固定房租与物业费' },
    { name: '云服务订阅', amount: 68, type: 'expense', cat: '📚 学习', frequency: 'monthly', dayOfMonth: 5, reminderDays: 3, note: '云服务器与开发者工具订阅' },
    { name: '办公软件会员', amount: 35, type: 'expense', cat: '📚 学习', frequency: 'monthly', dayOfMonth: 10, reminderDays: 3, note: '效率与协作软件月度订阅' },
    { name: '宽带与通讯套餐', amount: 99, type: 'expense', cat: '🏠 居住', frequency: 'monthly', dayOfMonth: 1, reminderDays: 3, note: '宽带及手机通讯月租' }
  ];

  // 月初/当月待确认固定账单（每月订阅模板在当月尚未确认入账且未跳过时生成待确认卡片）
  const pendingMonthlyBills = computed(() => {
    const currentMonth = todayStr.value.slice(0, 7); // YYYY-MM
    const todayDay = Number(todayStr.value.slice(8, 10)) || 1;
    const lastDay = new Date(todayDate.value.getFullYear(), todayDate.value.getMonth() + 1, 0).getDate();
    const handled = new Set([...(extState.confirmedMonthlyBills[currentMonth] || []),
      ...(extState.skippedMonthlyBills[currentMonth] || [])].map(String));

    // Amount and note are not identities. Two subscriptions may be priced and named alike.
    return (state.settings.ledgerTemplates || [])
      .filter(t => t.frequency === 'monthly' && t.enabled)
      .filter(t => !handled.has(String(t.id)) && !t.lastPosted?.startsWith(currentMonth))
      .map(t => {
        const day = Math.min(t.dayOfMonth, lastDay);
        const diff = day - todayDay;
        const statusLabel = diff === 0
          ? '今日到期'
          : diff < 0
            ? `本月 ${day} 日账单待确认`
            : `本月 ${day} 日扣款 · 月初预生成`;
        return {
          ...t,
          monthKey: currentMonth,
          statusLabel,
          isDue: diff <= (t.reminderDays ?? 3)
        };
      });
  });

  function postMonthlyBills(bills, date) {
    if (!bills.length) return 0;
    const month = todayStr.value.slice(0, 7);
    if (typeof date !== 'string' || !date.startsWith(`${month}-`) || todayKey(new Date(`${date}T12:00:00`)) !== date) {
      showToast('请为本月账单选择本月内的有效记账日期');
      return 0;
    }
    const ids = new Set(bills.map(t => String(t.id)));
    const templates = state.settings.ledgerTemplates.filter(t => ids.has(String(t.id)));
    if (templates.length !== ids.size) {
      showToast('账单模板编号重复，请先检查模板');
      return 0;
    }
    if (state.ledger.length + templates.length > COLLECTION_LIMITS.ledger) {
      showToast('账目数量将超出上限，未入账，请先导出并清理');
      return 0;
    }
    for (const t of templates) {
      state.ledger.unshift({ id: nextId(), templateId: t.id, type: t.type, amount: t.amount, note: t.note || t.name,
        cat: t.cat || CATEGORIES[0], date });
      t.lastPosted = date;
    }
    const confirmed = extState.confirmedMonthlyBills;
    const patch = { confirmedMonthlyBills: { ...confirmed, [month]: [...(confirmed[month] || []), ...ids] } };
    if (!persist(state, patch)) return 0;
    const [first] = templates;
    showToast(templates.length === 1
      ? `已确认入账「${first.name}」¥${Number(first.amount).toFixed(2)}`
      : `已批量确认入账 ${templates.length} 笔本月固定账单`);
    return templates.length;
  }

  function confirmMonthlyBill(templateId, customDate = todayStr.value) {
    const pending = pendingMonthlyBills.value.find(t => String(t.id) === String(templateId));
    return !!pending && postMonthlyBills([pending], customDate) === 1;
  }

  function confirmAllMonthlyBills(customDate = todayStr.value) {
    return postMonthlyBills(pendingMonthlyBills.value, customDate);
  }

  function skipMonthlyBill(templateId) {
    const t = pendingMonthlyBills.value.find(item => String(item.id) === String(templateId));
    if (!t) return false;
    const skipped = extState.skippedMonthlyBills;
    const next = [...(skipped[t.monthKey] || []), String(t.id)];
    if (!persist(null, { skippedMonthlyBills: { ...skipped, [t.monthKey]: next } }, { checkRelated: true })) return false;
    showToast(`已跳过本月「${t.name}」待确认账单`);
    return true;
  }

  const upcomingRenewals = computed(() => {
    const now = todayDate.value;
    const pending = new Set(pendingMonthlyBills.value.map(t => t.id));
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const build = (template, year, month) => {
      const lastDay = new Date(year, month + 1, 0).getDate();
      return new Date(year, month, Math.min(template.dayOfMonth, lastDay));
    };
    return (state.settings.ledgerTemplates || [])
      .filter(template => template.frequency === 'monthly' && template.enabled)
      .map(template => {
        let next = build(template, now.getFullYear(), now.getMonth());
        if (next < start || !pending.has(template.id)) {
          const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
          next = build(template, nextMonth.getFullYear(), nextMonth.getMonth());
        }
        const days = Math.round((next - start) / 86400000);
        return { ...template, nextDate: todayKey(next), days, dueSoon: days <= template.reminderDays };
      })
      .sort((a, b) => a.days - b.days);
  });

  function deleteLedgerRecord(id) {
    const idx = state.ledger.findIndex(r => r.id === id);
    if (idx < 0) return false;
    const removed = { ...state.ledger[idx] };
    // A loaded entry can share the current millisecond with its replacement.
    if (removed.id === Date.now()) lastId = Math.max(lastId, removed.id);
    const paidAt = removed.projectId && extState.projects.find(p => p.id === removed.projectId)?.paidAt;
    state.ledger.splice(idx, 1);
    const patch = releasePayment(removed);
    if (!persist(state, patch, { requireExtensions: !!removed.projectId })) return false;
    showUndo(`已删除账目「${removed.note}」`, () => {
      let restore = null;
      if (conflictsWithScheduledEntry(removed.templateId, removed.date)) return;
      if (removed.projectId) {
        const project = extState.projects.find(p => p.id === removed.projectId);
        if (project?.paidRecorded || state.ledger.some(r => r.projectId === removed.projectId)) {
          showToast('项目已重新入账，未重复恢复收入');
          return;
        }
        if (project) restore = { projects: extState.projects.map(p => p === project
          ? { ...p, paidRecorded: true, paidAt: paidAt || Date.now(), updatedAt: Date.now() } : p) };
      }
      if (restoreRow(state.ledger, idx, removed)) persist(state, restore, { requireExtensions: !!removed.projectId });
    });
    return true;
  }

  // 运动操作
  /* ---------------- 习惯打卡 ---------------- */
  const habits = computed(() => state.habits || []);

  function addHabit({ name, icon = 'leaf', target = 1 }) {
    const clean = String(name || '').trim().slice(0, HABIT_LIMITS.name);
    if (!clean) { showToast('习惯名称不能为空'); return false; }
    if (clean !== String(name || '').trim()) showToast(`习惯名称最多 ${HABIT_LIMITS.name} 字`);
    if (state.habits.length >= COLLECTION_LIMITS.habits) {
      showToast('习惯数量已达上限');
      return false;
    }
    if (state.habits.some(h => h.name === clean)) {
      showToast('已经有同名习惯了');
      return false;
    }
    const created = normaliseHabit({
      id: nextId(),
      name: clean,
      icon: HABIT_ICONS.includes(icon) ? icon : 'leaf',
      target: Math.min(HABIT_LIMITS.target, Math.max(1, Math.round(Number(target) || 1))),
      createdAt: Date.now(),
      log: {}
    });
    if (!created) { showToast('习惯格式无效'); return false; }
    state.habits = [...state.habits, created];
    return save();
  }

  function checkInHabit(id, day = habitDay()) {
    const idx = state.habits.findIndex(h => String(h.id) === String(id));
    if (idx < 0) return false;
    const before = state.habits[idx];
    const after = checkIn(before, day);
    if (after === before) return false;
    state.habits.splice(idx, 1, after);
    return save();
  }

  function clearHabitDay(id, day = habitDay()) {
    const idx = state.habits.findIndex(h => String(h.id) === String(id));
    if (idx < 0) return false;
    const before = state.habits[idx];
    const after = clearDay(before, day);
    if (after === before) return false;
    state.habits.splice(idx, 1, after);
    return save();
  }

  function deleteHabit(id) {
    const idx = state.habits.findIndex(h => String(h.id) === String(id));
    if (idx < 0) return false;
    state.habits = state.habits.filter(h => String(h.id) !== String(id));
    return save();
  }

  const habitToday = computed(() => todayProgress(state.habits, todayStr.value));

  function addSportRecord({ type = 'run', minutes, distance = 0 }) {
    if (state.sport.length >= COLLECTION_LIMITS.sport) {
      showToast(`运动记录最多保存 ${COLLECTION_LIMITS.sport} 条，请先导出并清理`);
      return false;
    }
    const mins = Number(minutes) || 0;
    const dist = Number(distance) || 0;
    if (!inRange(mins, INPUT_RULES.sportMinutes) || !inRange(dist, INPUT_RULES.sportDistance)) {
      showToast('请填写有效的运动时长（1–1440 分钟）与距离');
      return false;
    }
    state.sport.push({
      id: nextId(),
      type,
      minutes: mins,
      distance: dist,
      date: todayKey(),
      startAt: Date.now()
    });
    if (!save()) return false;
    return true;
  }

  function deleteSportRecord(id) {
    const idx = state.sport.findIndex(r => r.id === id);
    if (idx < 0) return;
    const removed = { ...state.sport[idx] };
    state.sport.splice(idx, 1);
    if (!save()) return;
    showUndo('已删除运动记录', () => {
      if (restoreRow(state.sport, idx, removed)) save();
    });
  }

  // 专注计时引擎
  const focusRemainingSec = computed(() => remainingFocus(state.focus, nowTick.value));
  const focusClockText = computed(() => {
    const rem = focusRemainingSec.value;
    return `${pad(Math.floor(rem / 60))}:${pad(rem % 60)}`;
  });
  const focusProgressPct = computed(() =>
    state.focus.total ? Math.min(100, Math.max(0, (1 - focusRemainingSec.value / state.focus.total) * 100)) : 0
  );
  const linkedFocusTask = computed(() => uniqueTaskById(state.todos, state.focus.taskId));

  // The display uses dueAt, not the last saved remaining seconds. A persisted cursor lets
  // the next tick/reload recover elapsed time across throttling, midnight and page exits.
  function checkpointFocus(now, force = false) {
    const session = state.focus;
    if (!session.running || !store.canWrite || (!force && now < retryBackgroundAt)) return;
    const since = session.lastCreditedAt ?? session.dueAt - Math.round(session.remaining * 1000);
    if (now < session.dueAt && (now <= since || (!force && now - since < FOCUS_CHECKPOINT_MS))) return;
    if (!applyFocusSettlement(settleFocus(session, now))) retryBackgroundAt = now + FOCUS_CHECKPOINT_MS;
  }

  function applyFocusSettlement(result, minutes) {
    const completed = result.completionContext;
    if (result.completed && completed) {
      try {
        state.pendingAlerts = upsertAlert(state.pendingAlerts, {
          sourceKind: 'focus',
          sourceId: `focus-${completed.dueAt}`,
          label: '专注时段已完成',
          text: completed.text.trim() || '本次专注已结束，可安排休息或开始下一项任务。',
          icon: 'alarm',
          dueAt: completed.dueAt,
          snoozedUntil: null,
          ...(completed.taskId !== null ? { taskId: completed.taskId } : {})
        }, Date.now());
      } catch (error) {
        // Keep the original timer/cursor intact so acknowledgement can free a slot
        // and the next checkpoint can credit this exact occurrence once.
        showToast(error instanceof RangeError ? '专注提醒暂未保存，请先处理待确认提醒' : '专注提醒格式异常，未更改原计时');
        return false;
      }
    }
    if (minutes !== undefined) state.settings.focusMinutes = minutes;
    for (const [day, seconds] of Object.entries(result.dayCredits)) {
      state.study[day] = (state.study[day] || 0) + seconds;
    }
    state.focus = { ...result.session };
    if (!save()) return false;
    if (result.completed) {
      if (state.soundOn) chime('done');
      showToast('专注时段已完成！');
    }
    return true;
  }

  function toggleFocusTimer() {
    nowTick.value = Date.now();
    const result = state.focus.running
      ? pauseFocus(state.focus, Date.now())
      : startFocus(state.focus, Date.now());
    return applyFocusSettlement(result);
  }

  function setFocusDuration(minutes, { reset = false, start = false } = {}) {
    const mins = Number(minutes);
    if (!Number.isInteger(mins) || mins < 1 || mins > 180) {
      showToast('专注时长需为 1–180 分钟整数');
      return false;
    }
    const now = Date.now();
    const result = resetFocus(state.focus, now, mins * 60);
    if (start) result.session = startFocus(result.session, now).session;
    return applyFocusSettlement(result, reset ? undefined : mins);
  }

  function linkTaskToFocus(taskId, goStudy = false) {
    const task = uniqueTaskById(state.todos, taskId);
    if (!task || task.done) {
      showToast('无法关联已完成或不存在的任务');
      return false;
    }
    if (state.focus.running) {
      showToast('请先暂停当前专注，再切换关联任务');
      return false;
    }
    state.focus = { ...state.focus, text: task.text, taskId: task.id };
    if (!save()) return false;
    showToast(`已将「${task.text}」设为当前专注任务`);
    if (goStudy) goto('study');
    return true;
  }

  function setFocusIntentText(text) {
    if (state.focus.running) {
      showToast('计时进行中，请先暂停再修改专注事项');
      return false;
    }
    const clean = String(text || '').trim().slice(0, 300);
    state.focus = { ...state.focus, text: clean, taskId: null };
    return save();
  }

  // 便签与知识笔记库操作（Workspace + noteMeta）
  function getNoteMeta(id) {
    const found = extState.noteMeta?.[String(id)];
    return {
      folder: found?.folder || '工作复盘',
      pinned: Boolean(found?.pinned)
    };
  }
  function nextNoteMeta(id, patch = {}) {
    const key = String(id || '');
    if (!key) return;
    const prev = getNoteMeta(key);
    return {
      ...extState.noteMeta,
      [key]: {
        folder: patch.folder !== undefined ? String(patch.folder || '工作复盘').slice(0, 24) : prev.folder,
        pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : prev.pinned
      }
    };
  }
  function updateNoteMeta(id, patch) {
    if (!state.notes.some(n => n.id === Number(id))) return false;
    return persist(null, { noteMeta: nextNoteMeta(id, patch) }, { checkRelated: true });
  }
  function toggleNotePin(id) {
    const prev = getNoteMeta(id);
    updateNoteMeta(id, { pinned: !prev.pinned });
  }

  function saveNoteRecord({ id, title, body, folder, pinned }) {
    try {
      const record = { title: String(title || '').trim(), body: String(body || '') };
      record.id = id ? Number(id) : nextId();
      while (!id && Object.hasOwn(extState.noteMeta, record.id)) record.id = nextId();
      state.notes = upsertNote(state.notes || [], record, Date.now());
      const patch = folder === undefined && pinned === undefined ? null : { noteMeta: nextNoteMeta(record.id, { folder, pinned }) };
      return persist(state, patch, { checkRelated: true }) && record.id;
    } catch (err) {
      showToast(err.message || '便签内容无效');
      return false;
    }
  }

  function removeNoteRecord(id) {
    const index = state.notes.findIndex(n => n.id === id);
    const target = state.notes[index];
    if (!target) return;
    const prev = extState.noteMeta[id];
    const noteMeta = { ...extState.noteMeta };
    delete noteMeta[id];
    state.notes = deleteNote(state.notes, id);
    if (!persist(state, prev ? { noteMeta } : null, { checkRelated: true })) return;
    showUndo(`已删除笔记「${target.title}」`, () => {
      if (!restoreRow(state.notes, index, target)) return;
      persist(state, prev ? { noteMeta: { ...extState.noteMeta, [id]: prev } } : null, { checkRelated: true });
    });
  }

  // 网址导航与常用链接操作（Workspace + linkMeta）
  const linkIndex = computed(() => indexLinkMeta(state.links, extState.linkMeta));
  function nextLinkId() {
    let id = nextId();
    while (Object.hasOwn(extState.linkMeta, linkMetaKey(id))) id = nextId();
    return id;
  }
  function getLinkMeta(url, id = state.links.find(link => link.url === url)?.id) {
    return linkIndex.value[linkMetaKey(id)] ?? defaultLinkMeta(url);
  }
  function updateLinkMeta(url, patch, id = state.links.find(link => link.url === url)?.id) {
    if (!state.links.some(link => link.id === id && link.url === url)) return false;
    const linkMeta = { ...linkIndex.value, [linkMetaKey(id)]: mergeLinkMeta(getLinkMeta(url, id), patch) };
    return persist(null, { linkMeta }, { checkRelated: true });
  }
  function toggleLinkPin(url, id) {
    return updateLinkMeta(url, { pinned: !getLinkMeta(url, id).pinned }, id);
  }
  function recordLinkVisit(url, id) {
    return updateLinkMeta(url, { visits: getLinkMeta(url, id).visits + 1, lastVisitedAt: Date.now() }, id);
  }

  function saveLinkRecord({ id, title, url, category, desc, pinned }) {
    try {
      const record = { title: String(title || '').trim(), url: String(url || '').trim() };
      record.id = id ? Number(id) : nextLinkId();
      const links = upsertLink(state.links, record, Date.now());
      const saved = links.find(link => link.id === record.id);
      const key = linkMetaKey(record.id);
      const indexed = linkIndex.value;
      const patch = category === undefined && desc === undefined && pinned === undefined
        ? (indexed === extState.linkMeta ? null : { linkMeta: indexed })
        : { linkMeta: { ...indexed, [key]: mergeLinkMeta(indexed[key] ?? defaultLinkMeta(saved.url), { category, desc, pinned }) } };
      state.links = links;
      return persist(state, patch, { checkRelated: true });
    } catch (err) {
      showToast(err.message || '请输入有效的名称和 https:// 网址');
      return false;
    }
  }

  function removeLinkRecord(id) {
    const index = state.links.findIndex(l => l.id === id);
    const target = state.links[index];
    if (!target) return;
    const key = linkMetaKey(id);
    const { [key]: prev, ...linkMeta } = linkIndex.value;
    state.links = deleteLink(state.links, id);
    if (!persist(state, prev ? { linkMeta } : null, { checkRelated: true })) return;
    showUndo(`已删除链接「${target.title}」`, () => {
      if (!restoreRow(state.links, index, target)) return;
      persist(state, prev ? { linkMeta: { ...extState.linkMeta, [key]: prev } } : null, { checkRelated: true });
    });
  }

  function moveLinkRecord(id, direction) {
    try {
      state.links = reorderLink(state.links || [], id, direction);
      save();
    } catch (err) {
      showToast(err.message || '排序失败');
    }
  }

  // 项目进度 / 客户合同与回款 / 课程与备考看板（Projects）
  const projectsList = computed(() => extState.projects || []);
  function addProject(payload = {}) {
    const name = String(payload.name || '').trim();
    if (!name) {
      showToast('请填写项目 / 客户 / 课程名称');
      return false;
    }
    const milestones = Array.isArray(payload.milestones)
      ? payload.milestones
        .map(m => (typeof m === 'string' ? { text: m, done: false } : m))
        .filter(m => m && String(m.text || '').trim())
        .map((m, idx) => ({
          id: `ms-${Date.now()}-${idx}`,
          text: String(m.text).trim().slice(0, 120),
          done: Boolean(m.done)
        }))
      : [];
    const entry = {
      id: `proj-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      mode: ['milestone', 'client', 'course'].includes(payload.mode) ? payload.mode : (currentRole.value.defaultProjectMode || 'milestone'),
      name: name.slice(0, 80),
      meta: String(payload.meta || '').trim().slice(0, 100),
      target: String(payload.target || '').trim().slice(0, 140),
      status: ['active', 'done', 'paused'].includes(payload.status) ? payload.status : 'active',
      amount: Math.max(0, Number(payload.amount) || 0),
      paidRecorded: Boolean(payload.paidRecorded),
      paidAt: Number(payload.paidAt) || 0,
      deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(payload.deadline || '')) ? String(payload.deadline) : '',
      milestones,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    if (extState.projects.length >= 80 || milestones.length > 40) {
      showToast('最多保存 80 个项目，每个项目最多 40 个节点');
      return false;
    }
    if (!persist(null, { projects: [entry, ...extState.projects] })) return false;
    showToast(`已创建「${entry.name}」`);
    return entry;
  }
  function updateProject(projectId, patch = {}) {
    const list = [...(extState.projects || [])];
    const idx = list.findIndex(p => p.id === projectId);
    if (idx < 0) return false;
    const prev = list[idx];
    const nextName = patch.name !== undefined ? String(patch.name).trim().slice(0, 80) : prev.name;
    if (!nextName) {
      showToast('名称不能为空');
      return false;
    }
    list[idx] = {
      ...prev,
      mode: ['milestone', 'client', 'course'].includes(patch.mode) ? patch.mode : prev.mode,
      name: nextName,
      meta: patch.meta !== undefined ? String(patch.meta).trim().slice(0, 100) : prev.meta,
      target: patch.target !== undefined ? String(patch.target).trim().slice(0, 140) : prev.target,
      status: ['active', 'done', 'paused'].includes(patch.status) ? patch.status : prev.status,
      amount: patch.amount !== undefined ? Math.max(0, Number(patch.amount) || 0) : prev.amount,
      paidRecorded: patch.paidRecorded !== undefined ? Boolean(patch.paidRecorded) : Boolean(prev.paidRecorded),
      paidAt: patch.paidAt !== undefined ? (Number(patch.paidAt) || 0) : (Number(prev.paidAt) || 0),
      deadline: patch.deadline !== undefined ? (/^\d{4}-\d{2}-\d{2}$/.test(String(patch.deadline)) ? String(patch.deadline) : '') : prev.deadline,
      updatedAt: Date.now()
    };
    return persist(null, { projects: list });
  }
  function deleteProject(projectId) {
    const before = [...(extState.projects || [])];
    const target = before.find(p => p.id === projectId);
    if (!target) return false;
    const index = before.indexOf(target);
    const hasIncome = () => state.ledger.some(r => r.projectId === projectId);
    const hadIncome = hasIncome();
    if (!persist(null, { projects: before.filter(p => p.id !== projectId) }, { checkRelated: true })) return false;
    showUndo(`已删除「${target.name}」`, () => {
      const projects = [...extState.projects];
      if (projects.length >= 80) return showToast('项目已满，无法恢复');
      const restored = hadIncome && !hasIncome() ? { ...target, paidRecorded: false, paidAt: 0 } : target;
      if (restoreRow(projects, index, restored)) persist(null, { projects }, { checkRelated: true });
    });
    return true;
  }
  function addProjectMilestone(projectId, text) {
    const clean = String(text || '').trim().slice(0, 120);
    if (!clean) {
      showToast('请输入节点名称');
      return false;
    }
    const project = extState.projects.find(p => p.id === projectId);
    if (!project) return false;
    if (project.milestones.length >= 40) {
      showToast('每个项目最多 40 个节点');
      return false;
    }
    const projects = extState.projects.map(p => {
      if (p.id !== projectId) return p;
      const ms = [...p.milestones, { id: `ms-${nextId()}`, text: clean, done: false }];
      return { ...p, milestones: ms, updatedAt: Date.now() };
    });
    return persist(null, { projects });
  }
  function toggleProjectMilestone(projectId, milestoneId) {
    const projects = extState.projects.map(p => {
      if (p.id !== projectId) return p;
      const ms = (p.milestones || []).map(m => m.id === milestoneId ? { ...m, done: !m.done } : m);
      const allDone = ms.length > 0 && ms.every(m => m.done);
      return {
        ...p,
        milestones: ms,
        status: allDone ? 'done' : p.status === 'done' ? 'active' : p.status,
        updatedAt: Date.now()
      };
    });
    return persist(null, { projects });
  }
  function deleteProjectMilestone(projectId, milestoneId) {
    const projects = extState.projects.map(p => {
      if (p.id !== projectId) return p;
      return {
        ...p,
        milestones: (p.milestones || []).filter(m => m.id !== milestoneId),
        updatedAt: Date.now()
      };
    });
    return persist(null, { projects });
  }
  function editProjectMilestone(projectId, milestoneId, text) {
    const clean = String(text || '').trim().slice(0, 120);
    if (!clean) {
      showToast('节点名称不能为空');
      return false;
    }
    const projects = extState.projects.map(p => {
      if (p.id !== projectId) return p;
      return {
        ...p,
        milestones: (p.milestones || []).map(m => m.id === milestoneId ? { ...m, text: clean } : m),
        updatedAt: Date.now()
      };
    });
    if (!persist(null, { projects })) return false;
    showToast('节点已更新');
    return true;
  }
  function pushMilestoneToTodo(project, milestone) {
    if (!project || !milestone) return false;
    const targetText = `[${project.name}] ${milestone.text}`;
    const exists = (state.todos || []).some(t => !t.done && t.text === targetText);
    if (exists) {
      showToast(`「${milestone.text}」已在未完成待办中`);
      return false;
    }
    const task = addTodo(targetText, {
      text: targetText,
      bucket: 'today',
      date: project.deadline || todayStr.value,
      priority: 'high',
      tag: project.mode === 'course' ? '学习课程' : project.mode === 'client' ? '客户交付' : '项目里程碑'
    });
    if (task) showToast(`已推送「${milestone.text}」至今日待办`);
    return Boolean(task);
  }
  function recordProjectPaymentToLedger(selected, amount, noteLabel = '') {
    const project = extState.projects.find(p => p.id === selected?.id);
    if (!project) return false;
    if (project.paidRecorded || state.ledger.some(r => r.projectId === project.id)) {
      showToast('该项目款项已全额入账，如需调整请前往账本编辑');
      return false;
    }
    const val = Number(amount || project?.amount || 0);
    if (!Number.isFinite(val) || val <= 0) {
      showToast('请输入有效的入账金额');
      return false;
    }
    const now = Date.now();
    const projects = extState.projects.map(p => p.id === project.id ? { ...p, paidRecorded: true, paidAt: now, updatedAt: now } : p);
    const ok = persistLedgerRecord({
      type: 'income',
      amount: val,
      cat: '💼 收入',
      note: `${project?.name || '客户项目'}${noteLabel ? ` · ${noteLabel}` : ' 回款'}`
    }, { projects }, { projectId: project.id });
    if (ok) {
      showToast(`已记入账本收入 ¥${val.toFixed(2)}`);
    }
    return ok;
  }
  function seedRoleSampleProjects(roleId = currentRole.value.id) {
    const presets = {
      developer: [
        {
          mode: 'milestone',
          name: '工作台 v2.4 核心重构',
          meta: '前端工程 · Vue 3 + Vite',
          target: '完成导航扩容与单元测试全量绿灯',
          deadline: todayStr.value,
          milestones: [
            { text: '梳理本地存储 Schema 兼容校验', done: true },
            { text: '完成响应式看板与快捷键接入', done: false },
            { text: '补充核心模块单测并执行静态构建', done: false }
          ]
        }
      ],
      creator: [
        {
          mode: 'milestone',
          name: '新品落地页视觉升级',
          meta: 'UI/UX 设计 · Figma 交付',
          target: '输出暗色适配规范与高对比组件库',
          deadline: todayStr.value,
          milestones: [
            { text: '检查主按钮 WCAG AA 对比度', done: true },
            { text: '导出字体与间距比例尺 Token', done: false },
            { text: '设计评审走查与动效标注', done: false }
          ]
        }
      ],
      student: [
        {
          mode: 'course',
          name: '数据结构与算法专项复盘',
          meta: '专业核心课 · 4 学分',
          target: '完成图论与动态规划专题刷题与错题卡片',
          deadline: todayStr.value,
          milestones: [
            { text: '整理树与图遍历模板笔记', done: true },
            { text: '完成 15 道经典动态规划题解', done: false },
            { text: '全真限时模考与耗时分析', done: false }
          ]
        }
      ],
      freelance: [
        {
          mode: 'client',
          name: '品牌官网改版与前端交付',
          meta: '客户 A · 首付 40% / 验收 60%',
          target: '本周五前完成响应式页面联调与尾款请款',
          amount: 12000,
          deadline: todayStr.value,
          milestones: [
            { text: '签约确认需求并收到 40% 首付款', done: true },
            { text: '完成核心交互页面部署预览', done: false },
            { text: '提交最终交付包并开具发票请尾款', done: false }
          ]
        }
      ],
      general: [
        {
          mode: 'milestone',
          name: '个人月度效能提升计划',
          meta: '日常目标 · 每周复盘',
          target: '建立稳定的任务整理与知识沉淀节奏',
          deadline: todayStr.value,
          milestones: [
            { text: '整理本周高优待办与常用网址书签', done: true },
            { text: '沉淀 2 篇工作复盘 Markdown 笔记', done: false },
            { text: '核对本月预算水位与固定账单', done: false }
          ]
        }
      ]
    };
    const list = presets[roleId] || presets.general;
    const existingNames = new Set((extState.projects || []).map(p => p.name));
    let count = 0;
    for (const tpl of list) {
      if (!existingNames.has(tpl.name)) {
        addProject(tpl);
        count++;
      }
    }
    if (!count) showToast('示例项目已在看板中');
    return count;
  }

  // 提醒与到期扫描
  const activeAlerts = computed(() => visibleAlerts(state.pendingAlerts, nowTick.value));
  const upcomingReminders = computed(() => upcomingEntries(state.reminders, state.pendingAlerts, nowTick.value));

  function handleAlert(alert, action) {
    if (action === 'view') {
      goto(alert.sourceKind === 'focus' ? 'study' : 'calendar');
      return;
    }
    try {
      if (action === 'complete-task') {
        const next = completeFocusTask(state, alert, Date.now());
        Object.assign(state, next);
        return finishTask(uniqueTaskById(state.todos, alert.taskId), '关联任务已完成');
      } else if (action === 'ack') {
        state.pendingAlerts = ackAlert(state.pendingAlerts, alert.sourceKind, alert.sourceId);
      } else if (action === 'snooze') {
        state.pendingAlerts = snoozeAlert(state.pendingAlerts, alert.sourceKind, alert.sourceId, Date.now(), 5);
      } else return false;
      if (!save()) return false;
      if (action === 'snooze') showToast('已延后 5 分钟提醒');
      return true;
    } catch (err) {
      showToast(err.message || '操作失败');
      return false;
    }
  }

  function ensureReminderCapacity() {
    if (state.reminders.length < COLLECTION_LIMITS.reminders) return true;
    showToast(`提醒最多保存 ${COLLECTION_LIMITS.reminders} 条，请先删除不再需要的提醒`);
    return false;
  }

  function addIntervalReminder(presetId, everyMinutes, customLabel = '') {
    if (!ensureReminderCapacity()) return false;
    try {
      const r = makeInterval(presetId, Number(everyMinutes));
      r.id = uniqueReminderId(presetId);
      if (customLabel) {
        r.label = customLabel.slice(0, TEXT_LIMITS.reminderLabel);
        r.text = `该「${r.label}」了`;
      }
      state.reminders.push(r);
      if (!save()) return false;
      return true;
    } catch (err) {
      showToast(err.message || '提醒间隔无效');
      return false;
    }
  }

  function addCountdownTimer(presetId, minutes, customLabel = '') {
    if (!ensureReminderCapacity()) return false;
    try {
      const r = makeTimer(presetId, Number(minutes));
      r.id = uniqueReminderId(presetId);
      if (customLabel) {
        r.label = customLabel.slice(0, TEXT_LIMITS.reminderLabel);
        r.text = customLabel;
      }
      state.reminders.push(r);
      if (!save()) return false;
      return true;
    } catch (err) {
      showToast(err.message || '倒计时设置无效');
      return false;
    }
  }

  function addScheduledReminder({ label, repeat, date, time }) {
    if (!ensureReminderCapacity()) return false;
    const clean = String(label || '').trim();
    if (!validateText(clean, TEXT_LIMITS.reminderLabel)) {
      showToast('请填写提醒事项名称');
      return false;
    }
    try {
      const now = new Date();
      const r = repeat === 'daily'
        ? makeDaily(clean, time, clean, now)
        : makeOnce(clean, date, time, clean, now);
      r.id = uniqueReminderId(repeat);
      state.reminders.push(r);
      if (!save()) return false;
      return true;
    } catch (err) {
      showToast(err.message || '请选择未来的有效日期与时间');
      return false;
    }
  }

  function toggleReminderPause(id) {
    const idx = state.reminders.findIndex(r => r.id === id);
    if (idx < 0) return;
    try {
      const cur = state.reminders[idx];
      state.reminders[idx] = cur.enabled ? pauseReminder(cur) : resumeReminder(cur);
      save();
    } catch {
      showToast('该提醒已过期，无法恢复');
    }
  }

  function restoreReminder(reminder, alert, index = state.reminders.length) {
    if (typeof reminder.taskId === 'number') {
      const owner = uniqueTaskById(state.todos, reminder.taskId);
      if (!owner || owner.done || owner.date !== reminder.date || owner.time !== reminder.time ||
          state.reminders.some(r => r.taskId === reminder.taskId)) return false;
    }
    if (!restoreRow(state.reminders, index, reminder)) return false;
    if (alert && !state.pendingAlerts.some(a => a.sourceKind === 'reminder' && a.sourceId === reminder.id)) {
      state.pendingAlerts.push(alert);
    }
    return true;
  }

  function deleteReminderById(id) {
    const idx = state.reminders.findIndex(r => r.id === id);
    if (idx < 0) return;
    const removed = { ...state.reminders[idx] };
    const alert = state.pendingAlerts.find(a => a.sourceKind === 'reminder' && a.sourceId === id);
    state.reminders.splice(idx, 1);
    state.pendingAlerts = removeSourceAlerts(state.pendingAlerts, 'reminder', id);
    if (!save()) return;
    showUndo(`已删除提醒「${removed.label}」`, () => {
      if (restoreReminder(removed, alert, idx)) save();
      else showToast('提醒或关联任务已变化，未恢复旧提醒');
    });
  }

  // 每秒心跳：更新专注倒计时、下班倒计时与到期提醒；分钟级时钟仅在跨分钟时更新
  setInterval(() => {
    const now = Date.now();
    nowTick.value = now;
    if (Math.floor(now / 60000) !== Math.floor(minuteTick.value / 60000)) {
      minuteTick.value = now;
    }
    if (!store.canWrite || now < retryBackgroundAt) return;
    checkpointFocus(now);
    if (now < retryBackgroundAt) return;
    const due = deliverableReminders(scanDue(toRaw(state.reminders), now), state.pendingAlerts);
    if (due.length > 0) {
      try {
        const pending = upsertAlerts(state.pendingAlerts, due.map(r => ({
          sourceKind: 'reminder', sourceId: r.id, label: r.label,
          text: r.text || r.label, icon: r.icon || 'bell',
          dueAt: r.kind === 'timer' ? r.endAt : r.nextAt, snoozedUntil: null
        })), now);
        const ids = new Set(due.map(r => r.id));
        const reminders = state.reminders.map(r => ids.has(r.id) ? advance(r, now) : r);
        state.pendingAlerts = pending;
        state.reminders = reminders;
        if (!save()) retryBackgroundAt = now + FOCUS_CHECKPOINT_MS;
        else if (state.soundOn) chime('done');
      } catch {
        retryBackgroundAt = now + FOCUS_CHECKPOINT_MS;
        showToast('提醒更新失败，请检查提醒设置');
      }
    }
  }, 1000);

  // 初始化应用外观与路由监听
  syncThemeDOM();
  checkpointFocus(Date.now(), true);
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (appearance.theme === 'system') syncThemeDOM();
  });

  // 快捷跳转与预填执行器
  function execShortcut(shortcut) {
    if (!shortcut || !shortcut.page) return false;
    if (shortcut.kind === 'prefill' && shortcut.payload) {
      const slot = shortcut.page === 'habits' ? shortcut.payload.field : shortcut.page === 'calendar' ? 'reminder' : shortcut.page;
      if (!Object.hasOwn(prefillState, slot) || slot === 'kind') return false;
      return goto(shortcut.page, null, () => {
        prefillState[slot] = { ...shortcut.payload, ts: Date.now() };
        prefillState.kind = slot;
        if (shortcut.page === 'todo' && shortcut.payload.text) showToast(`已为你带入「${shortcut.payload.text}」`);
      });
    }
    return goto(shortcut.page);
  }

  // 快捷命令执行器：本地解析或 AI 建议都必须由用户确认后调用一次
  function execIntent(intent, reportFailure) {
    const before = toastRevision;
    const ok = performIntent(intent);
    // Pass the validation error to batch callers before later successes replace it.
    if (!ok && before !== toastRevision) reportFailure?.(toastMessage.value);
    return ok;
  }

  function performIntent(intent) {
    if (!intent) return false;
    const p = intent.payload || {};
    switch (intent.kind) {
      case 'ledger': {
        const ok = addLedgerRecord({ type: p.type, amount: p.amount, note: p.note, cat: p.cat });
        if (ok) showToast(`已记入${p.type === 'income' ? '收入' : '支出'} ¥${Number(p.amount).toFixed(2)} · ${p.note || '记一笔'}`);
        return ok;
      }
      case 'todo': {
        const task = addTodo(p.text || '新任务', {
          bucket: 'today', date: p.date, time: p.time ?? '', priority: p.priority, tag: p.tag, text: p.text
        });
        if (task) showToast(`已添加待办「${task.text}」`);
        return Boolean(task);
      }
      case 'sport': {
        const ok = addSportRecord({ type: p.type, minutes: p.minutes, distance: p.distance || 0 });
        if (ok) showToast(`已记录运动 ${p.minutes} 分钟`);
        return ok;
      }
      case 'water': {
        const ok = addWater(Number(p.ml));
        if (ok) showToast(`已记录饮水 +${p.ml} ml`);
        return ok;
      }
      case 'steps': {
        const ok = updateSteps(Number(p.steps));
        if (ok) showToast(`今日步数已更新为 ${p.steps} 步`);
        return ok;
      }
      case 'focus':
        if (!setFocusDuration(Number(p.minutes), { start: true })) return false;
        showToast(`已启动 ${p.minutes} 分钟专注计时`);
        return true;
      case 'reminder': {
        const minutes = Number(p.minutes);
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
          showToast('提醒时长需为 1–1440 分钟');
          return false;
        }
        const ok = addCountdownTimer('custom', minutes, String(p.text || '').slice(0, TEXT_LIMITS.reminderLabel));
        if (ok) showToast(`已添加 ${minutes} 分钟后提醒「${p.text}」`);
        return ok;
      }
      case 'study': {
        const seconds = Number(p.minutes) * 60;
        if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 86400) {
          showToast('学习时长无效');
          return false;
        }
        state.study[todayKey()] = (state.study[todayKey()] || 0) + seconds;
        if (!save()) return false;
        showToast(`已累计专注学习 +${p.minutes} 分钟`);
        return true;
      }
      case 'note': {
        const title = String(p.title || '').trim();
        if (!title) {
          showToast('便签标题不能为空');
          return false;
        }
        const savedId = saveNoteRecord({ title, body: String(p.body || '').trim() });
        if (savedId) showToast(`已记录便签「${title}」`);
        return Boolean(savedId);
      }
      default:
        return false;
    }
  }

  // 备份导入与导出（完整工作台 Bundle + 向下兼容旧版纯 state 备份；绝不包含 AI 密钥）
  function exportBackupData({ full = false } = {}) {
    try {
      const raw = !store.canWrite;
      let json;
      if (raw) {
        // Defaults are just a view of an unreadable record. Preserve the actual bytes,
        // including whitespace or broken JSON; never validate or migrate this download.
        json = store.rawText();
        if (json === null) {
          showToast('无法读取原始记录，未导出空白备份，请先检查浏览器存储设置');
          return false;
        }
      } else {
        const data = toRaw(state);
        parseBackup(JSON.stringify(data));
        if (full && extensions.blocked) {
          showToast('扩展记录无法读取，请先单独导出主记录');
          return false;
        }
        const backup = full ? {
          format: 'lime-workbench-bundle', bundleVersion: 1, exportedAt: Date.now(),
          state: data, extState: decodeExtensions(toRaw(extState)),
          blocks: layoutItems(blocks.value), layoutCustomized: !followsRole(), appearance: toRaw(appearance)
        } : data;
        const limit = full ? MAX_BUNDLE_CHARS : MAX_BACKUP_CHARS;
        json = JSON.stringify(backup, null, 2);
        if (json.length > limit) json = JSON.stringify(backup);
        if (json.length > limit) throw new Error('备份超过容量上限');
      }
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `lime-workbench-${raw ? 'raw-' : full ? 'bundle-' : ''}${todayKey()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(raw ? '原始记录已导出，可能需要修复或使用较新版本打开' : '工作台数据备份已导出');
      return true;
    } catch {
      showToast('导出失败：请检查当前数据');
      return false;
    }
  }

  function importBundle(bundle, previous) {
    if (bundle.bundleVersion !== 1 || !Array.isArray(bundle.blocks) || !validateAppearance(bundle.appearance)) {
      throw new Error('无效工作台备份');
    }
    const imported = parseBackup(JSON.stringify(bundle.state));
    const ext = decodeExtensions(bundle.extState);
    const layout = sanitizeBlocksLayout(bundle.blocks);
    const prefs = { ...bundle.appearance, opacity: Math.max(0.45, bundle.appearance.opacity), motion: 'system' };
    const customized = bundle.layoutCustomized !== false;
    const committed = commitDashboard({ layout, customized, prefs, previous },
      () => persist(imported, ext, { replacement: true }));
    if (!committed) return false;
    showToast('完整工作台备份已成功导入');
    return true;
  }

  async function importBackupFile(file) {
    if (!file) return false;
    if (file.size > MAX_BUNDLE_CHARS * 4) {
      showToast('备份文件体积过大');
      return false;
    }
    const before = store.rawText();
    try {
      const previous = new Map([EXT_STORAGE_KEY, BLOCKS_LAYOUT_KEY, APPEARANCE_STORAGE_KEY].map(key => [key, localStore.getItem(key)]));
      const text = await file.text();
      if (text.length > MAX_BUNDLE_CHARS) throw new Error('备份超过容量上限');
      const parsed = JSON.parse(text);
      const full = parsed?.format === 'lime-workbench-bundle';
      if (before !== store.rawText() || (full && [...previous].some(([key, raw]) => localStore.getItem(key) !== raw))) {
        showToast('读取备份期间工作台数据已变更，请重新确认导入');
        return false;
      }
      if (full) return importBundle(parsed, previous);
      const imported = parseBackup(text);
      if (!persist(imported, null, { replacement: true })) return false;
      showToast('备份已成功导入');
      return true;
    } catch {
      showToast('备份文件格式无效，未覆盖当前数据');
      return false;
    }
  }

  // 月度预算水位线与超支告警 + 历史工作日报归档时间线
  const monthlyBudget = computed(() => extState.monthlyBudget || 3000);
  function setMonthlyBudget(rawVal) {
    const val = Math.round(Number(rawVal) || 0);
    if (!Number.isFinite(val) || val < 100 || val > 10_000_000) {
      showToast('月度预算需设置在 100 – 10,000,000 元之间');
      return false;
    }
    if (!persist(null, { monthlyBudget: val })) return false;
    showToast(`月度预算已更新为 ¥${val.toLocaleString()}`);
    return true;
  }
  const budgetStatus = computed(() => {
    const budget = monthlyBudget.value;
    const expense = currentMonthSummary.value.expense || 0;
    const remaining = budget - expense;
    const rawPct = budget > 0 ? (expense / budget) * 100 : 0;
    const percent = Math.min(100, Math.round(rawPct));
    const status = rawPct > 100 ? 'over' : rawPct >= 80 ? 'warning' : 'normal';
    const message = status === 'over'
      ? `已超出月度预算 ¥${Math.abs(remaining).toFixed(2)}（${Math.round(rawPct)}%）`
      : status === 'warning'
        ? `已使用 ${Math.round(rawPct)}% 预算，剩余额度 ¥${remaining.toFixed(2)}`
        : `预算水位正常，剩余可用 ¥${remaining.toFixed(2)}`;
    return { budget, expense, remaining, rawPct: Math.round(rawPct), percent, status, message };
  });

  const reportArchive = computed(() => extState.reportArchive || []);
  function archiveStandupReport(payload = {}) {
    const { title, range = 'today', markdown, stats = {}, doneCount, doingCount, focusMinutes } = payload;
    const cleanMd = String(markdown || '').trim();
    if (!cleanMd) {
      showToast('日报内容为空，无法归档');
      return false;
    }
    if (cleanMd.length > 20000) {
      showToast('归档内容超过 20000 字符，请下载 Markdown 保留全文');
      return false;
    }
    const doneVal = Number(doneCount ?? stats.done) || 0;
    const doingVal = Number(doingCount ?? stats.doing) || 0;
    const focusVal = Number(focusMinutes ?? stats.focus) || 0;
    const date = todayStr.value;
    const entry = {
      id: `rep-${date}-${range === 'week' ? 'week' : 'today'}`,
      date,
      range: range === 'week' ? 'week' : 'today',
      title: String(title || `${date} 工作${range === 'week' ? '周报' : '日报'}`).slice(0, 120),
      markdown: cleanMd,
      doneCount: doneVal,
      doingCount: doingVal,
      focusMinutes: focusVal,
      stats: {
        done: doneVal,
        doing: doingVal,
        focus: focusVal
      },
      createdAt: Date.now()
    };
    const existingIdx = extState.reportArchive.findIndex(r => r.date === date && r.range === entry.range);
    const list = [...extState.reportArchive];
    if (existingIdx >= 0) {
      entry.id = list[existingIdx].id;
      list.splice(existingIdx, 1, entry);
    } else {
      list.unshift(entry);
    }
    if (!persist(null, { reportArchive: list.slice(0, 60) })) return false;
    showToast(existingIdx >= 0 ? '已更新今日归档记录' : '已归档至历史日报时间线');
    return true;
  }
  function deleteArchivedReport(id) {
    const idx = extState.reportArchive.findIndex(r => String(r.id) === String(id));
    if (idx < 0) return false;
    const removed = { ...extState.reportArchive[idx] };
    const next = [...extState.reportArchive];
    next.splice(idx, 1);
    if (!persist(null, { reportArchive: next })) return false;
    showUndo(`已删除归档「${removed.title}」`, () => {
      const restored = [...extState.reportArchive];
      if (restored.length >= 60 || restored.some(r => r.date === removed.date && r.range === removed.range)) {
        showToast('归档已更新或已满，未覆盖现有记录');
        return;
      }
      if (restoreRow(restored, idx, removed)) persist(null, { reportArchive: restored });
    });
    return true;
  }

  function clearAllData() {
    if (!persist(defaultState(), null, { replacement: true, reset: true })) return false;
    layoutCustomized = false;
    blocks.value = DEFAULT_BLOCKS.map(b => ({ ...b }));
    standupDraft.blockers = '';
    standupDraft.highlights = '';
    try {
      localStore.removeItem(BLOCKS_LAYOUT_KEY);
      localStore.removeItem(STANDUP_DRAFT_KEY);
    } catch {
      showToast('工作台记录已清空，但布局或日报草稿未能清理');
      return false;
    }
    showToast('已清空本机工作台记录');
    return true;
  }

  if (typeof window !== 'undefined') {
    autoPostLedgerTemplates();
    watch(todayStr, () => autoPostLedgerTemplates());
    if (extensions.blocked && store.canWrite) showToast('扩展记录无法读取，已保留原数据，主记录仍可用');
  }

  singleton = {
    state,
    extState,
    appearance,
    storageBlocked,
    storageReadOnly,
    replacementRevision,
    nowTick,
    nowDate,
    ...navigation,
    railCollapsed,
    breakOpen,
    ledgerDialogOpen,
    editingLedgerRecord,
    openLedgerDialog,
    closeLedgerDialog,
    blocks,
    visibleBlocks,
    moveBlock,
    setBlockSpan,
    isBlockVisible,
    toggleBlockVisible,
    resetBlocksLayout,
    ROLE_IDS,
    ROLE_PROFILES,
    currentRole,
    visibleNavPages,
    applyRoleFrame,
    dismissRolePrompt,
    toggleShowAllModules,
    importWebsitePresets,
    prefillState,
    consumePrefill,
    standupDraft,
    copyText,
    confirmState,
    askConfirm,
    closeConfirm,
    acceptConfirm,
    toastMessage,
    toastVisible,
    undoMessage,
    undoVisible,
    workspaceName,
    userDisplayName,
    userAvatar,
    greetingText,
    formattedDate,
    todayStr,
    openTodayTasks,
    overdueCount,
    waterTodayMl,
    waterPercent,
    stepsToday,
    stepsPercent,
    studySecondsOn,
    studyTodayMinutes,
    studyPercent,
    offWorkStatus,
    todaySchedule,
    todayShift,
    addWorkTemplate,
    updateWorkTemplate,
    deleteWorkTemplate,
    applyWorkSchedule,
    removeWorkSchedule,
    currentMonthSummary,
    monthlyBudget,
    setMonthlyBudget,
    budgetStatus,
    rhythmStats,
    focusRemainingSec,
    focusClockText,
    focusProgressPct,
    linkedFocusTask,
    activeAlerts,
    upcomingReminders,
    save,
    showToast,
    showUndo,
    triggerUndo,
    execIntent,
    execShortcut,
    toggleRailCollapsed,
    updateAppearance,
    toggleDarkTheme,
    resetAppearanceToDefault,
    addTodo,
    updateTodo,
    toggleTodo,
    deleteTodo,
    clearCompletedTodos,
    getSubtasks,
    setSubtasks,
    addSubtask,
    toggleSubtask,
    removeSubtask,
    RECURRENCE_LABELS,
    getTaskRecurrence,
    setTaskRecurrence,
    quadrantOfTask,
    matrixQuadrants,
    moveTaskToQuadrant,
    addWater,
    undoWater,
    updateSteps,
    allLedgerCategories,
    addLedgerCategory,
    removeLedgerCategory,
    addLedgerRecord,
    updateLedgerRecord,
    deleteLedgerRecord,
    addLedgerTemplate,
    updateLedgerTemplate,
    toggleLedgerTemplate,
    deleteLedgerTemplate,
    applyLedgerTemplate,
    autoPostLedgerTemplates,
    SUBSCRIPTION_PRESETS,
    pendingMonthlyBills,
    confirmMonthlyBill,
    confirmAllMonthlyBills,
    skipMonthlyBill,
    upcomingRenewals,
    breakMinutes,
    setBreakMinutes,
    reportArchive,
    archiveStandupReport,
    deleteArchivedReport,
    addSportRecord,
    habits,
    habitToday,
    addHabit,
    checkInHabit,
    clearHabitDay,
    uncheckHabitToday: clearHabitDay,
    deleteHabit,
    deleteSportRecord,
    toggleFocusTimer,
    setFocusDuration,
    linkTaskToFocus,
    setFocusIntentText,
    getNoteMeta,
    updateNoteMeta,
    toggleNotePin,
    saveNoteRecord,
    removeNoteRecord,
    getLinkMeta,
    updateLinkMeta,
    toggleLinkPin,
    recordLinkVisit,
    saveLinkRecord,
    removeLinkRecord,
    moveLinkRecord,
    projectsList,
    addProject,
    updateProject,
    deleteProject,
    addProjectMilestone,
    editProjectMilestone,
    toggleProjectMilestone,
    deleteProjectMilestone,
    pushMilestoneToTodo,
    recordProjectPaymentToLedger,
    seedRoleSampleProjects,
    handleAlert,
    addIntervalReminder,
    addCountdownTimer,
    addScheduledReminder,
    toggleReminderPause,
    deleteReminderById,
    exportBackupData,
    importBackupFile,
    clearAllData,
    canCompleteFocusTask: alert => canCompleteFocusTask(state, alert),
    humanRemain: r => humanRemain(r, nowTick.value),
    reminderProgress: r => Math.round(progress(r, nowTick.value) * 100)
  };

  return singleton;
}
