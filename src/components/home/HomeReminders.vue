<script setup>
import { computed } from 'vue';
import { useWorkbench } from '../../composables/useWorkbench.js';
import { asset } from '../../lib/assets.js';

const wb = useWorkbench();
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const upcoming = computed(() => {
  const renewals = wb.upcomingRenewals.value.filter(r => r.dueSoon).map(r => ({
    sourceKind: 'renewal', sourceId: r.id, label: `${r.name} 续费`, dueAt: new Date(`${r.nextDate}T09:00:00`).getTime()
  }));
  return [...wb.upcomingReminders.value, ...renewals]
    .sort((a, b) => a.dueAt - b.dueAt).slice(0, 4);
});

function dueLabel(item) {
  const d = new Date(item.dueAt);
  const day = d.toDateString() === wb.nowDate.value.toDateString() ? '今天' : `${d.getMonth() + 1}月${d.getDate()}日`;
  return item.sourceKind === 'renewal' ? day : `${day} ${clock.format(d)}`;
}
</script>

<template>
  <section class="panel glass rim card reminders-panel">
    <div class="panel-head">
      <h2 class="panel-title">
        <img :src="asset('assets/icons/alarm-clock.svg')" alt="" />近期提醒
        <span v-if="wb.activeAlerts.value.length" class="badge badge-coral">{{ wb.activeAlerts.value.length }} 条待处理</span>
      </h2>
      <button class="btn btn-text" type="button" aria-label="管理全部提醒" @click="wb.goto('calendar')">日历与提醒</button>
    </div>
    <TransitionGroup v-if="upcoming.length" name="list-anim" tag="ol" class="upcoming">
      <li v-for="item in upcoming" :key="`${item.sourceKind}:${item.sourceId}`" class="upcoming-row">
        <span class="up-dot" aria-hidden="true"></span>
        <div>
          <time>{{ dueLabel(item) }}{{ item.isSnoozed ? ' · 已推迟' : '' }}</time>
          <strong>{{ item.label }}</strong>
        </div>
      </li>
    </TransitionGroup>
    <div v-else class="reminder-empty">
      <p>暂无近期提醒</p>
      <button type="button" class="btn btn-soft btn-sm" @click="wb.goto('calendar')">
        <img :src="asset('assets/icons/calendar-plus.svg')" alt="" />配置提醒
      </button>
    </div>
  </section>
</template>

<style scoped>
.upcoming { list-style: none; padding: 0; margin: 0; }
.upcoming-row { position: relative; display: flex; align-items: flex-start; gap: var(--s3); overflow-wrap: anywhere; }
.upcoming-row + .upcoming-row { padding-top: var(--s3); }
.up-dot { position: relative; width: 8px; height: 8px; margin-top: 6px; flex: none; border-radius: 50%; background: var(--line-strong); }
.upcoming-row:first-child .up-dot { background: var(--brand); box-shadow: 0 0 0 4px var(--brand-pale); }
.upcoming-row:first-child time { color: var(--brand-deep); }
time { color: var(--muted); font-size: var(--text-meta); font-variant-numeric: tabular-nums; }
strong { display: block; font-weight: 600; }
.reminder-empty {
  display: flex; align-items: center; gap: var(--s2); flex-wrap: wrap; justify-content: space-between;
  min-height: 72px; padding: var(--s3); background: var(--surface-soft); color: var(--muted);
  border-radius: var(--radius-control); font-size: var(--text-sm);
}
</style>
