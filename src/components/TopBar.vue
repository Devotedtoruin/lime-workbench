<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { asset } from '../lib/assets.js';
import { useWorkbench, PAGE_LABELS } from '../composables/useWorkbench.js';
import { useWeather } from '../composables/useWeather.js';

const wb = useWorkbench();
const weather = useWeather();

const emit = defineEmits(['open-command', 'open-notifications']);

const scrolled = ref(false);
const pageLabel = computed(() => PAGE_LABELS[wb.currentPage.value] || '今天');
const weatherLabel = computed(() => {
  const w = weather.weatherData;
  if (!w.loaded) return '天气';
  return `${w.summary} ${w.temp}`;
});

const alertCount = computed(() => wb.activeAlerts.value.length);
// Without a saved name/avatar, show a neutral placeholder instead of "我" next to "你".
const hasIdentity = computed(() =>
  Boolean(wb.state.settings.displayName?.trim() || wb.state.settings.avatar?.trim() || wb.state.settings.avatarImage)
);

function onScroll() {
  scrolled.value = window.scrollY > 8;
}
onMounted(() => window.addEventListener('scroll', onScroll, { passive: true }));
onBeforeUnmount(() => window.removeEventListener('scroll', onScroll));
</script>

<template>
  <header class="topbar glass rim" :class="{ 'is-scrolled': scrolled }">
    <div class="topbar-left">
      <button
        class="btn-icon menu-btn"
        type="button"
        aria-label="打开导航菜单"
        aria-haspopup="dialog"
        aria-controls="workbench-rail"
        :aria-expanded="wb.mobileDrawerOpen.value"
        @click="wb.mobileDrawerOpen.value = true"
      >
        <span class="menu-bars" aria-hidden="true"><i></i><i></i><i></i></span>
      </button>
      <div class="crumb">
        <span class="crumb-page">{{ pageLabel }}</span>
        <span class="crumb-sep" aria-hidden="true">·</span>
        <span class="crumb-now">{{ wb.formattedDate.value }}</span>
      </div>
    </div>

    <div class="topbar-actions">
      <!-- 快捷命令 -->
      <button class="command-trigger" type="button" aria-label="快捷命令" title="搜索与快捷命令（Ctrl K）" aria-haspopup="dialog" @click="emit('open-command')">
        <img :src="asset('assets/icons/search.svg')" alt="" />
        <span>快捷命令</span>
        <kbd>Ctrl K</kbd>
      </button>

      <button class="topbar-mini" type="button" title="休息一下（R）" aria-label="休息一下" aria-haspopup="dialog" @click="wb.breakOpen.value = true">
        <img :src="asset('assets/icons/coffee.svg')" alt="" />
        <span>休息</span>
      </button>
      <button class="topbar-mini report-btn" type="button" title="写日报（D）" aria-label="写日报" @click="wb.goto('standup')">
        <img :src="asset('assets/icons/clipboard-list.svg')" alt="" />
        <span>日报</span>
      </button>
      <!-- 天气胶囊 -->
      <button class="weather-pill" type="button" title="查看天气与通勤" @click="wb.goto('weather')">
        <img :src="weather.weatherData.icon" alt="" />
        <span>{{ weatherLabel }}</span>
        <small>{{ weather.weatherData.place }}</small>
      </button>

      <!-- 提醒 -->
      <button
        class="btn-icon notif-btn"
        type="button"
        :aria-label="alertCount ? `待处理提醒，${alertCount} 条` : '待处理提醒'"
        aria-haspopup="dialog"
        title="待处理提醒"
        @click="emit('open-notifications')"
      >
        <img :src="asset('assets/icons/bell.svg')" alt="" />
        <span v-if="alertCount" class="notif-badge">{{ alertCount > 99 ? '99+' : alertCount }}</span>
      </button>

      <!-- 真实个人头像（替代旧的播放按钮） -->
      <button class="topbar-avatar" type="button" aria-label="设置与美化" title="设置与美化" @click="wb.goto('me')">
        <span class="avatar-frame" aria-hidden="true">
          <img v-if="wb.userAvatar.value.kind === 'image'" :src="wb.userAvatar.value.value" alt="" />
          <img v-else-if="!hasIdentity" class="avatar-placeholder" :src="asset('assets/icons/circle-user-round.svg')" alt="" />
          <template v-else>{{ wb.userAvatar.value.value }}</template>
        </span>
        <span v-if="hasIdentity" class="avatar-name">{{ wb.userDisplayName.value }}</span>
      </button>
    </div>
  </header>
</template>

<style scoped>
.topbar-mini {
  display: inline-flex; align-items: center; gap: 6px; height: 38px; padding: 0 11px; white-space: nowrap;
  border: 1px solid var(--line); border-radius: var(--radius-control); background: color-mix(in srgb, var(--surface) 74%, transparent);
  color: var(--ink-soft); font-size: var(--text-sm); font-weight: 600;
  transition: border-color var(--motion-fast), background var(--motion-fast);
}
.topbar-mini img { width: 15px; height: 15px; opacity: .65; }
.topbar-mini:hover { border-color: var(--line-strong); background: var(--surface); }

.topbar {
  position: sticky; top: var(--topbar-top); z-index: 30;
  display: flex; align-items: center; justify-content: space-between; gap: var(--s4);
  min-height: var(--topbar-height); padding: var(--s2) var(--s3) var(--s2) var(--s4);
  border-radius: calc(var(--radius-card) - 2px);
  transition: box-shadow var(--motion-base) var(--ease-out), border-color var(--motion-base);
}
.topbar.is-scrolled { box-shadow: var(--shadow-md), inset 0 1px 0 var(--glass-rim); border-color: var(--line-strong); }

.topbar-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
.menu-btn { display: none; }
.menu-bars { position: relative; display: block; width: 18px; height: 12px; }
.menu-bars i { position: absolute; left: 0; width: 18px; height: 2px; border-radius: 2px; background: currentColor; }
.menu-bars i:nth-child(1) { top: 0; }
.menu-bars i:nth-child(2) { top: 5px; }
.menu-bars i:nth-child(3) { top: 10px; }

.crumb { display: flex; align-items: baseline; gap: var(--s2); min-width: 0; white-space: nowrap; }
.crumb-page { font-size: var(--text-body); font-weight: 700; color: var(--ink); letter-spacing: -.01em; }
.crumb-sep { color: var(--muted); opacity: .6; }
.crumb-now { font-size: var(--text-body); color: var(--muted); }

.topbar-actions { display: flex; align-items: center; gap: var(--s2); min-width: 0; }

.command-trigger {
  display: flex; align-items: center; gap: 9px;
  width: clamp(150px, 20vw, 260px); min-height: 38px; padding: 0 10px 0 12px;
  border: 1px solid var(--line); border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--surface-soft) 82%, transparent);
  color: var(--muted); text-align: left;
  transition: border-color var(--motion-fast), color var(--motion-fast), background-color var(--motion-fast);
}
.command-trigger:hover { border-color: var(--line-strong); color: var(--ink-soft); background: var(--surface); }
.command-trigger img { width: 17px; height: 17px; opacity: .6; }
.command-trigger span { flex: 1; min-width: 0; font-size: var(--text-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
kbd {
  font-family: inherit; font-size: var(--text-meta); color: var(--muted);
  border: 1px solid var(--line); border-radius: 5px; background: var(--surface);
  padding: 1px 5px; white-space: nowrap;
}

.weather-pill {
  display: flex; align-items: center; gap: 7px;
  min-height: 38px; padding: 0 12px;
  border: 1px solid transparent; border-radius: var(--radius-pill);
  background: transparent; color: var(--ink-soft);
  transition: background-color var(--motion-fast), border-color var(--motion-fast);
}
.weather-pill:hover { background: var(--surface-soft); border-color: var(--line); }
.weather-pill img { width: 20px; height: 20px; object-fit: contain; }
.weather-pill span, .weather-pill small { max-width: 8em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.weather-pill span { font-size: var(--text-sm); font-weight: 600; }
.weather-pill small { font-size: var(--text-2xs); color: var(--muted); }

.notif-btn { position: relative; width: 38px; height: 38px; flex-basis: 38px; }
.notif-badge {
  position: absolute; top: 3px; right: 3px;
  min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px;
  background: var(--coral); color: var(--surface);
  font-size: 10px; font-weight: 750; line-height: 16px; text-align: center;
  font-variant-numeric: tabular-nums;
}

/* 顶栏头像 */
.topbar-avatar {
  display: flex; align-items: center; gap: 8px; min-width: 0;
  min-height: 38px; padding: 3px 10px 3px 4px;
  border: 1px solid var(--line); border-radius: var(--radius-pill);
  background: var(--surface); box-shadow: var(--shadow-sm);
  transition: transform var(--motion-fast) var(--ease-spring), border-color var(--motion-fast);
}
.topbar-avatar:hover { transform: translateY(-1px); border-color: color-mix(in srgb, var(--brand) 34%, var(--line)); }
.avatar-frame {
  width: 30px; height: 30px; flex: 0 0 30px; border-radius: 50%; overflow: hidden;
  display: grid; place-items: center;
  background: var(--brand-pale); color: var(--brand-deep);
  font-size: var(--text-body); font-weight: 750;
}
.avatar-frame img { width: 100%; height: 100%; object-fit: cover; }
.avatar-placeholder { width: 18px !important; height: 18px !important; object-fit: contain; opacity: .55; }
.avatar-name { font-size: var(--text-sm); font-weight: 650; max-width: 90px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

@container workbench (max-width: 1120px) {
  .weather-pill small, .avatar-name { display: none; }
  .topbar-avatar { padding: 3px; }
}
@container workbench (max-width: 960px) {
  .command-trigger { width: 44px; padding: 0; justify-content: center; }
  .topbar-mini { width: 38px; padding: 0; justify-content: center; }
  .command-trigger span, .command-trigger kbd, .topbar-mini span { display: none; }
}
@container workbench (max-width: 660px) {
  .weather-pill span { display: none; }
}
@media (max-width: 860px) {
  .topbar { padding: var(--s1); gap: var(--s1); }
  .topbar-left, .topbar-actions { gap: var(--s1); }
  .crumb-page { overflow: hidden; text-overflow: ellipsis; }
  .menu-btn { display: grid; }
  .menu-btn, .command-trigger, .topbar-mini, .notif-btn { width: 44px; height: 44px; flex: 0 0 44px; }
  .command-trigger, .topbar-mini { background: transparent; border-color: transparent; }
  .command-trigger img, .topbar-mini img { width: 18px; height: 18px; opacity: .78; }
  /* Page shortcuts live in the drawer. Keep search, rest and alerts in reach. */
  .report-btn, .weather-pill, .topbar-avatar, .crumb-now, .crumb-sep { display: none; }
}
</style>
