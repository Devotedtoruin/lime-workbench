<script setup>
import { computed, defineAsyncComponent, h, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { workbenchShortcut } from '../js/keyboard.js';
import { useWorkbench } from './composables/useWorkbench.js';
import SideRail from './components/SideRail.vue';
import TopBar from './components/TopBar.vue';
import CommandPalette from './components/CommandPalette.vue';
import TaskDialog from './components/TaskDialog.vue';
import LedgerDialog from './components/LedgerDialog.vue';
import NotificationCenter from './components/NotificationCenter.vue';
import MobileNav from './components/MobileNav.vue';
import BreakOverlay from './components/BreakOverlay.vue';
import HomeView from './views/HomeView.vue';

const wb = useWorkbench();
// View Transitions already animate the page shell. Keep the CSS page-enter only as the
// fallback for browsers without it, otherwise both run and the new snapshot fades twice.
const supportsViewTransition = typeof document !== 'undefined' &&
  typeof document.startViewTransition === 'function';

const commandOpen = ref(false);
const notificationsOpen = ref(false);
const shortcutsOpen = ref(false);
const taskDialog = ref({ open: false, task: null });

// The service worker precaches these chunks, including their styles, for offline navigation.
const page = loader => defineAsyncComponent({
  loader,
  delay: 0,
  loadingComponent: () => h('p', { role: 'status' }, '页面加载中…'),
  errorComponent: () => h('div', { class: 'panel glass', role: 'alert' }, [
    h('p', '页面资源暂时不可用，请检查网络后重试。'),
    h('button', { type: 'button', class: 'btn btn-soft', onClick: () => location.reload() }, '重新加载')
  ])
});
const views = {
  home: HomeView,
  todo: page(() => import('./views/TodoView.vue')),
  projects: page(() => import('./views/ProjectsView.vue')),
  study: page(() => import('./views/StudyView.vue')),
  standup: page(() => import('./views/StandupView.vue')),
  calendar: page(() => import('./views/CalendarView.vue')),
  bookmarks: page(() => import('./views/BookmarksView.vue')),
  notes: page(() => import('./views/NotesView.vue')),
  toolbox: page(() => import('./views/ToolboxView.vue')),
  ledger: page(() => import('./views/LedgerView.vue')),
  habits: page(() => import('./views/HabitsView.vue')),
  sport: page(() => import('./views/SportView.vue')),
  weather: page(() => import('./views/WeatherView.vue')),
  me: page(() => import('./views/SettingsView.vue'))
};
const currentView = computed(() => views[wb.currentPage.value] || HomeView);

function openTask(task = null) {
  taskDialog.value = { open: true, task };
}

const gChordActive = ref(false);
let gChordTimer = null;

function clearGChord() {
  gChordActive.value = false;
  if (gChordTimer) {
    clearTimeout(gChordTimer);
    gChordTimer = null;
  }
}

function armGChord() {
  clearGChord();
  gChordActive.value = true;
  gChordTimer = setTimeout(() => {
    gChordActive.value = false;
    gChordTimer = null;
  }, 1100);
}

// Teleports make DOM order unreliable: a confirmation can cover a dialog mounted on body.
const layers = [
  { id: 'confirm', selector: '.confirm-modal', open: () => wb.confirmState.open, close: wb.closeConfirm },
  { id: 'break', selector: '.break-overlay', open: () => wb.breakOpen.value, close: () => { wb.breakOpen.value = false; } },
  { id: 'shortcuts', selector: '.shortcuts', open: () => shortcutsOpen.value, close: () => { shortcutsOpen.value = false; } },
  { id: 'notifications', selector: '.notif-modal', open: () => notificationsOpen.value, close: () => { notificationsOpen.value = false; } },
  { id: 'ledger', selector: '.ledger-modal', open: () => wb.ledgerDialogOpen.value, close: wb.closeLedgerDialog },
  { id: 'task', selector: '[aria-labelledby="task-dialog-title"]', open: () => taskDialog.value.open, close: () => { taskDialog.value.open = false; } },
  { id: 'command', selector: '.command-overlay [role="dialog"]', open: () => commandOpen.value, close: () => { commandOpen.value = false; } },
  { id: 'drawer', selector: '.rail.is-mobile-open', open: () => wb.mobileDrawerOpen.value, close: () => { wb.mobileDrawerOpen.value = false; } }
];
const layer = computed(() => layers.find(item => item.open()));

function onKeydown(event) {
  const current = layer.value;
  // Let the control handle its event first, but not the page's window-level listeners.
  if (current) event.stopPropagation();
  const action = workbenchShortcut(event, current?.id, gChordActive.value);
  if (gChordActive.value && !event.repeat) clearGChord();
  if (!action) return;
  event.preventDefault();
  switch (action) {
    case 'dismiss': current.close(); break;
    case 'cancel-chord': break;
    case 'chord': armGChord(); break;
    case 'command': commandOpen.value = !commandOpen.value; break;
    case 'shortcuts': shortcutsOpen.value = true; break;
    case 'task': openTask(); break;
    case 'break': wb.breakOpen.value = true; break;
    default: wb.goto(action);
  }
}

function dialogFocusables(root) {
  return [...root.querySelectorAll(
    'a[href],button,input,select,textarea,[tabindex],[contenteditable="true"]'
  )].filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') &&
    el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
}

// Some touch browsers do not focus clicked buttons. Remember the actual trigger, even if
// the target was an icon and the child component moves focus as soon as it renders.
let clicked = null;
let opener = null;
const coveredFocus = new Map();
function onClickCapture(event) {
  clicked = event.target.closest?.('button,a[href],[role="button"],[tabindex]');
}

watch(layer, (next, previous) => {
  const trigger = clicked?.isConnected ? clicked : document.activeElement;
  clicked = null;
  if (!next) return;
  clearGChord();
  if (!previous) opener = trigger;
  else if (previous.open()) coveredFocus.set(previous, trigger);
});

watch(layer, (current, previous, onCleanup) => {
  if (!current) {
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
    coveredFocus.clear();
    return;
  }
  const dialog = document.querySelector(current.selector);
  if (!dialog) return;
  if (previous?.open()) {
    const covered = document.querySelector(previous.selector);
    if (covered) {
      covered.inert = true;
      onCleanup(() => { covered.inert = false; });
    }
  }
  const saved = coveredFocus.get(current);
  coveredFocus.delete(current);
  const items = dialogFocusables(dialog);
  const target = items.includes(saved) ? saved :
    items.find(el => el.matches('[autofocus],.rail-item[aria-current="page"],.command-row input')) ||
    items.find(el => el.matches('.rail-item')) || items[0];
  target?.focus({ preventScroll: true });
}, { flush: 'post' });

function onDialogKeydown(event) {
  clicked = null;
  if (event.key !== 'Tab' || !layer.value || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const dialog = document.querySelector(layer.value.selector);
  if (!dialog) { event.preventDefault(); return; }
  const items = dialogFocusables(dialog);
  const boundary = event.shiftKey ? items[0] : items.at(-1);
  if (!items.includes(document.activeElement) || document.activeElement === boundary) {
    event.preventDefault();
    (event.shiftKey ? items.at(-1) : items[0])?.focus();
  }
}

onMounted(() => {
  document.addEventListener('click', onClickCapture, true);
  document.addEventListener('keydown', onDialogKeydown, true);
  document.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => {
  clearGChord();
  document.removeEventListener('click', onClickCapture, true);
  document.removeEventListener('keydown', onDialogKeydown, true);
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="scene" aria-hidden="true"></div>

  <div v-if="wb.storageBlocked.value" class="storage-banner" role="alert" :inert="!!layer">
    <span>本地存储不可写：修改不会保存。请先导出备份，再检查浏览器存储设置。</span>
    <button class="btn btn-soft btn-sm" type="button" @click="wb.exportBackupData()">导出备份</button>
  </div>

  <div class="shell" :inert="!!layer && layer.id !== 'drawer'" :class="{ 'rail-collapsed': wb.railCollapsed.value, 'is-readonly': wb.storageReadOnly.value }">
    <SideRail />

    <div class="content-col" :inert="layer?.id === 'drawer'">
      <TopBar
        @open-command="commandOpen = true"
        @open-notifications="notificationsOpen = true"
      />

      <main class="content" id="mainContent" style="view-transition-name: main-content">
        <component
          :is="currentView"
          :key="wb.currentPage.value"
          :class="{ 'page-enter': !supportsViewTransition }"
          @open-command="commandOpen = true"
          @new-task="openTask"
        />
      </main>
    </div>
  </div>

  <MobileNav :inert="!!layer" />
  <BreakOverlay />

  <CommandPalette v-model:open="commandOpen" @new-task="openTask" />
  <TaskDialog v-model:open="taskDialog.open" :task="taskDialog.task" />
  <LedgerDialog
    :open="wb.ledgerDialogOpen.value"
    :record="wb.editingLedgerRecord.value"
    @update:open="val => { wb.ledgerDialogOpen.value = val; if (!val) wb.editingLedgerRecord.value = null; }"
  />
  <NotificationCenter v-model:open="notificationsOpen" />

  <div v-if="wb.confirmState.open" class="overlay confirm-overlay" @click.self="wb.closeConfirm()">
    <section class="modal glass rim confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
      <div class="modal-head">
        <h2 id="confirm-dialog-title">{{ wb.confirmState.title }}</h2>
      </div>
      <p class="confirm-message">{{ wb.confirmState.message }}</p>
      <div class="modal-actions">
        <button class="btn btn-soft" type="button" @click="wb.closeConfirm()">取消</button>
        <button
          class="btn"
          :class="wb.confirmState.danger ? 'btn-danger' : 'btn-primary'"
          type="button"
          @click="wb.acceptConfirm()"
        >
          {{ wb.confirmState.confirmText }}
        </button>
      </div>
    </section>
  </div>

  <div v-if="shortcutsOpen" class="overlay" @click.self="shortcutsOpen = false">
    <section class="modal glass rim shortcuts" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
      <div class="modal-head">
        <h2 id="shortcuts-title">键盘快捷键</h2>
        <button class="btn btn-soft btn-sm" type="button" @click="shortcutsOpen = false">关闭</button>
      </div>
      <dl class="shortcut-list">
        <div><dt><kbd>Ctrl</kbd><kbd>K</kbd></dt><dd>打开快捷命令 / 全局搜索</dd></div>
        <div><dt><kbd>N</kbd></dt><dd>快速新建任务</dd></div>
        <div><dt><kbd>G</kbd><span>+</span><kbd>T</kbd></dt><dd>跳转「计划待办」页面</dd></div>
        <div><dt><kbd>G</kbd><span>+</span><kbd>P</kbd></dt><dd>跳转「项目与进度」页面</dd></div>
        <div><dt><kbd>G</kbd><span>+</span><kbd>B</kbd></dt><dd>跳转「网址导航」页面</dd></div>
        <div><dt><kbd>G</kbd><span>+</span><kbd>K</kbd></dt><dd>跳转「知识笔记库」页面</dd></div>
        <div><dt><kbd>G</kbd><span>+</span><kbd>U</kbd></dt><dd>跳转「职业工具箱」页面</dd></div>
        <div><dt><kbd>G</kbd><span>+</span><kbd>L</kbd></dt><dd>跳转「账本」页面</dd></div>
        <div><dt><kbd>G</kbd><span>+</span><kbd>H</kbd></dt><dd>跳转「今天」首页看板</dd></div>
        <div><dt><kbd>G</kbd><span>+</span><kbd>D</kbd></dt><dd>跳转「工作日报」页面</dd></div>
        <div><dt><kbd>G</kbd><span>+</span><kbd>C</kbd></dt><dd>跳转「日历与提醒」页面</dd></div>
        <div><dt><kbd>↑</kbd><kbd>↓</kbd></dt><dd>任务列表上下焦点巡航（空格完成 / E 编辑）</dd></div>
        <div><dt><kbd>F</kbd></dt><dd>打开专注计时</dd></div>
        <div><dt><kbd>R</kbd></dt><dd>开启间歇休息</dd></div>
        <div><dt><kbd>?</kbd></dt><dd>显示快捷键指南</dd></div>
        <div><dt><kbd>Esc</kbd></dt><dd>关闭当前弹层</dd></div>
      </dl>
    </section>
  </div>

  <div v-if="gChordActive" class="chord-indicator" role="status" aria-live="polite">
    <kbd>G</kbd>
    <span>按 <kbd>T</kbd> 待办 · <kbd>P</kbd> 项目 · <kbd>B</kbd> 网址 · <kbd>K</kbd> 笔记 · <kbd>U</kbd> 工具箱 · <kbd>L</kbd> 账本</span>
  </div>

  <div class="toast" :class="{ 'is-show': wb.toastVisible.value }" role="status" aria-live="polite">
    {{ wb.toastMessage.value }}
  </div>
  <div class="undo-bar" :inert="!!layer || !wb.undoVisible.value" :class="{ 'is-show': wb.undoVisible.value }" role="status" aria-live="polite">
    <span>{{ wb.undoMessage.value }}</span>
    <button type="button" @click="wb.triggerUndo()">撤销</button>
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  min-height: 100vh;
  padding: var(--shell-gap);
  padding-top: calc(var(--shell-gap) + env(safe-area-inset-top));
  padding-left: calc(var(--sidebar-w) + var(--shell-gap) * 2);
  transition: padding-left var(--motion-slow) var(--ease-spring);
}
.shell.rail-collapsed { padding-left: calc(var(--sidebar-w-collapsed) + var(--shell-gap) * 2); }

.content-col {
  flex: 1;
  min-width: 0;
  max-width: var(--content-max);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: var(--shell-gap);
  container-type: inline-size;
  container-name: workbench;
}
.content { flex: 1; min-width: 0; }

@media (max-width: 860px) {
  .shell, .shell.rail-collapsed {
    padding: env(safe-area-inset-top) 0 calc(84px + env(safe-area-inset-bottom));
    /* Mobile uses an overlay drawer, so release desktop rail space immediately. */
    transition: none;
  }
  .content-col { gap: 10px; padding: 10px max(16px, env(safe-area-inset-right)) 8px max(16px, env(safe-area-inset-left)); }
}

.storage-banner {
  position: relative; z-index: 1;
  display: flex; align-items: center; justify-content: center; gap: 12px; flex-wrap: wrap;
  margin: 8px 16px; padding: 10px 14px;
  border: 1px solid var(--coral);
  border-radius: var(--radius-control);
  background: var(--coral-pale); color: var(--ink);
  font-size: var(--text-body);
}
.shell.is-readonly form,
.shell.is-readonly .btn-primary,
.shell.is-readonly .task-list,
.shell.is-readonly .checkbox,
.shell.is-readonly .focus-play,
.shell.is-readonly .agenda-actions,
.shell.is-readonly .shift-actions,
.shell.is-readonly .template-actions,
.shell.is-readonly .habit-check {
  pointer-events: none; opacity: .55; cursor: not-allowed;
}

.shortcuts { width: min(440px, 100%); padding: 20px 22px 18px; }
.shortcuts .modal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.shortcuts h2 { font-size: 17px; font-weight: 750; }
.shortcut-list { display: flex; flex-direction: column; gap: 2px; margin: 0; }
.shortcut-list > div { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 8px 0; border-bottom: 1px solid var(--line); }
.shortcut-list > div:last-child { border-bottom: 0; }
.shortcut-list dt { display: flex; gap: 4px; margin: 0; }
.shortcut-list dd { margin: 0; color: var(--muted); font-size: var(--text-body); }
.shortcut-list kbd, .chord-indicator kbd {
  display: inline-grid; place-items: center; min-width: 24px; height: 24px; padding: 0 6px;
  border: 1px solid var(--line-strong); border-bottom-width: 2px; border-radius: 6px;
  background: var(--surface-soft); color: var(--ink-soft); font-size: var(--text-2xs); font-weight: 650;
}
.shortcut-list dt span { font-size: 11px; color: var(--muted); align-self: center; }
.chord-indicator {
  position: fixed; bottom: 24px; right: 24px; z-index: 95;
  display: inline-flex; align-items: center; gap: 8px;
  padding: 8px 14px; border-radius: 99px;
  border: 1px solid var(--brand); background: color-mix(in srgb, var(--surface) 94%, transparent);
  box-shadow: var(--shadow-md); font-size: var(--text-meta); color: var(--ink-soft);
}
.confirm-overlay { z-index: 122; }
.confirm-modal { width: min(420px, 100%); padding: 20px 22px 18px; }
.confirm-message { margin: 8px 0 18px; color: var(--ink-soft); font-size: var(--text-body); line-height: 1.6; }
.btn-danger { background: var(--coral); border-color: var(--coral); color: #fff; }
.btn-danger:hover:not(:disabled) { opacity: .92; }
</style>
