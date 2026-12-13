<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { asset } from '../lib/assets.js';
import { useWorkbench } from '../composables/useWorkbench.js';

const wb = useWorkbench();
const hasIdentity = computed(() =>
  Boolean(wb.state.settings.displayName?.trim() || wb.state.settings.avatar?.trim() || wb.state.settings.avatarImage)
);

const openTodoCount = computed(() => wb.state.todos.filter(t => !t.done).length);

const allNavItems = [
  { page: 'home', label: '今天', icon: 'sun-medium' },
  { page: 'todo', label: '任务', icon: 'list-checks' },
  { page: 'projects', label: '项目', icon: 'briefcase' },
  { page: 'study', label: '专注', icon: 'timer' },
  { page: 'standup', label: '日报', icon: 'clipboard-list' },
  { page: 'calendar', label: '日历', icon: 'calendar-days' }
];
const allToolsItems = [
  { page: 'bookmarks', label: '网址', icon: 'tags' },
  { page: 'notes', label: '笔记', icon: 'book-open' },
  { page: 'toolbox', label: '工具箱', icon: 'zap' }
];
const allLifeItems = [
  { page: 'ledger', label: '账本', icon: 'wallet-cards' },
  { page: 'habits', label: '习惯', icon: 'leaf' },
  { page: 'sport', label: '运动', icon: 'activity' },
  { page: 'weather', label: '天气', icon: 'cloud-sun' }
];

const groups = [
  { label: '工作', items: allNavItems },
  { label: '知识与工具', items: allToolsItems },
  { label: '生活', items: allLifeItems },
  { label: '个人', items: [{ page: 'me', label: '设置', icon: 'settings' }] }
];
const visibleGroups = computed(() => {
  // Search and deep links can lead outside the role's usual pages.
  const visible = new Set([...wb.visibleNavPages.value, wb.currentPage.value]);
  return groups.map(({ label, items }) => ({ label, items: items.filter(item => visible.has(item.page)) }))
    .filter(group => group.items.length);
});
const isFocusedRole = computed(() => wb.currentRole.value.navPages.length < 14);
const moduleToggleLabel = computed(() => wb.extState.showAllModules ? '仅显示常用模块' : '显示全部模块');

const drawerOpen = computed(() => wb.mobileDrawerOpen.value);
function navigate(page) {
  wb.goto(page);
  wb.mobileDrawerOpen.value = false;
}

const mobile = ref(false);
const nav = ref(null);
// App manages dialog focus and its return target. Scroll only the rail, not the page.
function revealItem(item) {
  const pane = nav.value;
  if (!item || !pane || (mobile.value && !drawerOpen.value)) return;
  const bounds = pane.getBoundingClientRect();
  const rect = item.getBoundingClientRect();
  if (rect.top < bounds.top) pane.scrollTop += rect.top - bounds.top - 4;
  else if (rect.bottom > bounds.bottom) pane.scrollTop += rect.bottom - bounds.bottom + 4;
}
function revealCurrent() {
  revealItem(nav.value?.querySelector('[aria-current="page"]'));
}
watch([drawerOpen, mobile, visibleGroups], revealCurrent, { flush: 'post' });

const systemDark = ref(false);
const dark = computed(() => wb.appearance.theme === 'dark' || (wb.appearance.theme === 'system' && systemDark.value));
let viewport, scheme;
function syncScheme() { systemDark.value = scheme.matches; }
function syncViewport() {
  mobile.value = viewport.matches;
  if (!mobile.value) wb.mobileDrawerOpen.value = false;
}
onMounted(() => {
  viewport = window.matchMedia('(max-width: 860px)');
  scheme = window.matchMedia('(prefers-color-scheme: dark)');
  syncViewport();
  syncScheme();
  revealCurrent();
  viewport.addEventListener('change', syncViewport);
  scheme.addEventListener('change', syncScheme);
});
onBeforeUnmount(() => {
  viewport?.removeEventListener('change', syncViewport);
  scheme?.removeEventListener('change', syncScheme);
});
</script>

<template>
  <div
    v-if="drawerOpen"
    class="rail-backdrop"
    aria-hidden="true"
    @click="wb.mobileDrawerOpen.value = false"
  />

  <aside
    id="workbench-rail"
    class="rail glass rim"
    :class="{ 'is-collapsed': wb.railCollapsed.value, 'is-mobile-open': drawerOpen }"
    :role="drawerOpen ? 'dialog' : undefined"
    :aria-modal="drawerOpen || undefined"
    :inert="mobile && !drawerOpen"
    aria-label="主导航"
  >
    <!-- 品牌与当前职业空间 -->
    <a class="rail-brand" href="#home" aria-label="返回今天" @click.prevent="navigate('home')">
      <span class="rail-mark">
        <img :src="asset('assets/brand.svg')" alt="" />
      </span>
      <span class="rail-brand-copy">
        <strong>{{ wb.workspaceName.value }}</strong>
        <small>{{ wb.currentRole.value.name }} · {{ wb.currentRole.value.workspaceLabel }}</small>
      </span>
    </a>

    <nav ref="nav" class="rail-nav" aria-label="工作台页面" @focusin="revealItem($event.target)">
      <template v-for="group in visibleGroups" :key="group.label">
        <p class="rail-group">{{ group.label }}</p>
        <button
          v-for="item in group.items"
          :key="item.page"
          type="button"
          class="rail-item"
          :class="{ 'is-active': wb.currentPage.value === item.page }"
          :aria-current="wb.currentPage.value === item.page ? 'page' : undefined"
          :aria-label="item.page === 'todo' && openTodoCount ? `任务，${openTodoCount} 条待办` : item.label"
          :title="wb.railCollapsed.value ? item.label : undefined"
          @click="navigate(item.page)"
        >
          <img :src="asset(`assets/icons/${item.icon}.svg`)" alt="" />
          <span class="rail-label">{{ item.label }}</span>
          <span v-if="item.page === 'todo' && openTodoCount" class="rail-count">{{ openTodoCount }}</span>
        </button>
      </template>

      <button
        v-if="isFocusedRole"
        type="button"
        class="rail-mode-toggle"
        :aria-label="moduleToggleLabel"
        :title="moduleToggleLabel"
        :aria-expanded="wb.extState.showAllModules"
        @click="wb.toggleShowAllModules()"
      >
        <img :src="asset('assets/icons/sliders-horizontal.svg')" alt="" />
        <span class="rail-label">{{ moduleToggleLabel }}</span>
      </button>
    </nav>

    <div class="rail-foot">
      <button class="rail-user" type="button" title="设置头像与职业角色" @click="navigate('me')">
        <span class="rail-avatar" aria-hidden="true">
          <img v-if="wb.userAvatar.value.kind === 'image'" :src="wb.userAvatar.value.value" alt="" />
          <img v-else-if="!hasIdentity" class="rail-avatar-placeholder" :src="asset('assets/icons/circle-user-round.svg')" alt="" />
          <template v-else>{{ wb.userAvatar.value.value }}</template>
        </span>
        <span class="rail-user-copy">
          <strong>{{ wb.state.settings.displayName?.trim() || '设置形象' }}</strong>
          <small>{{ wb.currentRole.value.name }}</small>
        </span>
      </button>

      <div class="rail-tools">
        <button
          class="btn-icon rail-tool"
          type="button"
          :aria-label="dark ? '切换到浅色外观' : '切换到深色外观'"
          :title="dark ? '浅色外观' : '深色外观'"
          @click="wb.toggleDarkTheme()"
        >
          <img :src="asset(`assets/icons/${dark ? 'sun-medium' : 'moon'}.svg`)" alt="" />
        </button>
        <button
          class="btn-icon rail-tool collapse-btn"
          type="button"
          :aria-label="wb.railCollapsed.value ? '展开侧边栏' : '收起侧边栏'"
          :aria-expanded="!wb.railCollapsed.value"
          :title="wb.railCollapsed.value ? '展开侧边栏' : '收起侧边栏'"
          @click="wb.toggleRailCollapsed()"
        >
          <img
            :src="asset('assets/icons/panel-left.svg')"
            alt=""
            :style="{ transform: wb.railCollapsed.value ? 'rotate(180deg)' : 'none', transition: 'transform 220ms var(--ease-spring)' }"
          />
        </button>
        <button
          class="btn-icon rail-tool rail-close"
          type="button"
          aria-label="关闭导航"
          @click="wb.mobileDrawerOpen.value = false"
        >
          <img :src="asset('assets/icons/x.svg')" alt="" />
        </button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.rail {
  position: fixed;
  z-index: 40;
  inset: var(--shell-gap) auto var(--shell-gap) var(--shell-gap);
  width: var(--sidebar-w);
  border-radius: calc(var(--radius-card) + 6px);
  display: flex;
  flex-direction: column;
  padding: 14px 12px 12px;
  overflow-x: hidden;
  overflow-y: auto;
  box-shadow: var(--shadow-sm), inset 0 1px 0 var(--glass-rim);
  transition: width var(--motion-slow) var(--ease-spring);
}
.rail.is-collapsed { width: var(--sidebar-w-collapsed); }

/* 品牌 */
.rail-brand {
  display: flex; align-items: center; gap: 11px;
  padding: 2px 8px 12px; text-decoration: none; color: var(--ink);
  min-width: 0; flex-shrink: 0;
}
.rail-mark {
  width: 36px; height: 36px; flex: 0 0 36px; border-radius: 11px;
  display: grid; place-items: center; overflow: hidden;
  background: var(--brand-grad); box-shadow: var(--shadow-brand);
  transition: transform var(--motion-base) var(--ease-spring);
}
.rail-brand:hover .rail-mark { transform: translateY(-1px) scale(1.04); }
.rail-mark img { width: 100%; height: 100%; object-fit: cover; }
.rail-brand-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.rail-brand-copy strong {
  font-size: var(--text-md); font-weight: 800; letter-spacing: -.02em;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  color: var(--brand-deep);
}
.rail-brand-copy small, .rail-user-copy small { font-size: var(--text-meta); color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* 导航 */
.rail-nav {
  flex: 1 1 auto;
  min-height: 48px;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0 2px 6px;
  overscroll-behavior: contain;
}
.rail-group {
  margin: 10px 10px 4px; font-size: var(--text-meta); font-weight: 700;
  letter-spacing: .12em; text-transform: uppercase; color: var(--muted);
  flex-shrink: 0;
}
.rail-group:first-child { margin-top: 2px; }
.rail-item {
  position: relative; display: flex; align-items: center; gap: 11px;
  width: 100%; min-height: 38px; padding: 0 11px; flex-shrink: 0;
  border: 1px solid transparent; border-radius: var(--radius-control);
  background: transparent; color: var(--ink-soft); text-align: left;
  font-size: var(--text-body); font-weight: 550;
  transition: background-color var(--motion-fast), color var(--motion-fast), border-color var(--motion-fast);
}
.rail-item img { width: 18px; height: 18px; flex: 0 0 18px; opacity: .66; transition: transform var(--motion-fast), opacity var(--motion-fast); }
.rail-item:hover { background: color-mix(in srgb, var(--ink) 5%, transparent); color: var(--ink); }
.rail-item:focus-visible, .rail-mode-toggle:focus-visible { outline-offset: -3px; }
.rail-item:hover img { opacity: .9; transform: scale(1.06); }
.rail-item.is-active {
  background: var(--brand-pale);
  border-color: color-mix(in srgb, var(--brand) 16%, transparent);
  color: var(--brand-deep); font-weight: 700;
}
.rail-item.is-active img { opacity: 1; }
.rail-item.is-active::before {
  content: ""; position: absolute; left: -1px; top: 9px; bottom: 9px;
  width: 3px; border-radius: 0 3px 3px 0;
  background: var(--brand); box-shadow: 0 0 0 0 transparent;
}
.rail-label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rail-count {
  min-width: 20px; height: 19px; padding: 0 6px; display: inline-grid; place-items: center;
  border-radius: 6px; background: var(--surface); border: 1px solid var(--line);
  color: var(--muted); font-size: var(--text-2xs); font-weight: 650; font-variant-numeric: tabular-nums;
}
.rail-mode-toggle {
  display: flex; align-items: center; justify-content: center; gap: var(--s3);
  margin: var(--s2) 0 2px;
  min-height: 36px;
  padding: 0 10px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--muted);
  font-size: var(--text-sm);
  font-weight: 600;
  text-align: left;
  flex-shrink: 0;
  transition: border-color var(--motion-fast), color var(--motion-fast), background-color var(--motion-fast);
}
.rail-mode-toggle img { width: 18px; height: 18px; opacity: .7; }
.rail-mode-toggle:hover {
  border-color: var(--brand);
  color: var(--brand-deep);
  background: var(--brand-pale);
}

/* 底部：个人头像 */
.rail-foot {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--line);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.rail-user {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px;
  padding: 5px; border: 1px solid transparent; border-radius: var(--radius-control);
  background: transparent; text-align: left;
  transition: background-color var(--motion-fast), border-color var(--motion-fast);
}
.rail-user:hover { background: color-mix(in srgb, var(--ink) 5%, transparent); border-color: var(--line); }
.rail-avatar {
  width: 34px; height: 34px; flex: 0 0 34px; border-radius: 10px; overflow: hidden;
  display: grid; place-items: center;
  background: var(--brand-pale); color: var(--brand-deep);
  font-size: var(--text-md); font-weight: 750;
  border: 1px solid color-mix(in srgb, var(--brand) 18%, var(--line));
}
.rail-avatar img { width: 100%; height: 100%; object-fit: cover; }
.rail-avatar-placeholder { width: 19px !important; height: 19px !important; object-fit: contain; opacity: .55; }
.rail-user-copy { display: flex; flex-direction: column; min-width: 0; }
.rail-user-copy strong { font-size: var(--text-body); font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rail-tools { display: flex; align-items: center; gap: 1px; }
.rail-tool { width: 34px; height: 34px; flex: 0 0 34px; border-radius: 9px; }
.rail-tool img { width: 17px; height: 17px; }
.rail-close { display: none; }

/* ---------- 收起为纯图标 ---------- */
.rail.is-collapsed .rail-brand { justify-content: center; padding: 2px 0 12px; }
.rail.is-collapsed .rail-brand-copy,
.rail.is-collapsed .rail-label,
.rail.is-collapsed .rail-count,
.rail.is-collapsed .rail-group,
.rail.is-collapsed .rail-user-copy { display: none; }
.rail.is-collapsed .rail-item { justify-content: center; padding: 0; }
.rail.is-collapsed .rail-nav { align-items: stretch; }
.rail.is-collapsed .rail-foot { flex-direction: column; align-items: center; gap: 4px; }
.rail.is-collapsed .rail-user { flex: 0 0 auto; padding: 3px; }
.rail.is-collapsed .rail-tools { flex-direction: column; }

/* ---------- 移动端 off-canvas 抽屉 ---------- */
@media (max-width: 860px) {
  .rail, .rail.is-collapsed {
    inset: 0 auto 0 0;
    height: 100%;
    border-radius: 0 calc(var(--radius-card) + 6px) calc(var(--radius-card) + 6px) 0;
    transform: translateX(calc(-100% - 24px));
    width: min(calc(304px + env(safe-area-inset-left)), 90vw);
    padding-top: calc(var(--s3) + env(safe-area-inset-top));
    padding-left: calc(var(--s3) + env(safe-area-inset-left));
    padding-bottom: calc(var(--s3) + env(safe-area-inset-bottom));
    overscroll-behavior: contain;
    visibility: hidden; pointer-events: none;
    /* A breakpoint change isn't a drawer dismissal. Hide with the backdrop. */
    transition: none;
  }
  .rail.is-mobile-open, .rail.is-collapsed.is-mobile-open {
    transform: none; visibility: visible; pointer-events: auto;
    transition: transform var(--motion-slow) var(--ease-spring);
  }
  .rail-item, .rail-mode-toggle { min-height: 44px; padding: 0 12px; }
  .rail-user { min-height: 44px; }
  .rail-tool { width: 44px; height: 44px; flex: 0 0 44px; }
  .rail.is-collapsed .rail-brand { justify-content: flex-start; padding: 2px 8px 14px; }
  .rail.is-collapsed .rail-brand-copy { display: flex; }
  .rail.is-collapsed .rail-label, .rail.is-collapsed .rail-group { display: block; }
  .rail.is-collapsed .rail-count { display: inline-grid; }
  .rail.is-collapsed .rail-item { justify-content: flex-start; padding: 0 12px; }
  .rail.is-collapsed .rail-foot { flex-direction: row; align-items: center; }
  .rail.is-collapsed .rail-user { flex: 1; padding: 5px; }
  .rail.is-collapsed .rail-user-copy { display: flex; }
  .rail.is-collapsed .rail-tools { flex-direction: row; }
  .rail-tool.collapse-btn { display: none; }
  .rail-close { display: grid; width: 44px; height: 44px; flex: 0 0 44px; }
  .rail-backdrop {
    position: fixed; inset: 0; z-index: 39; border: 0; padding: 0;
    background: rgb(15 23 42 / .42);
    backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px);
    animation: fade-in var(--motion-base) var(--ease-out);
  }
}
</style>
