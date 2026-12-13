<script setup>
import { computed } from 'vue';
import { asset } from '../../lib/assets.js';
import { useWorkbench } from '../../composables/useWorkbench.js';
import { reviewFor } from '../../../js/review.js';

defineProps({ kind: { type: String, required: true } });
const wb = useWorkbench();
const summary = wb.currentMonthSummary;
const budget = wb.budgetStatus;
const rhythm = wb.rhythmStats;
const review = computed(() => reviewFor(wb.todayStr.value, wb.state));
const spark = computed(() => {
  const values = rhythm.value.dailyStudy;
  const max = Math.max(...values);
  if (!max) return null;
  const points = values.map((v, i) => `${i * 46 + 2},${46 - 40 * v / max}`);
  return { line: points.join(' '), label: `近 7 天每日专注分钟数：${values.join('、')}` };
});
</script>

<template>
  <section v-if="kind === 'today'" class="kpi-strip panel glass rim" aria-label="今日关键指标">
    <template v-for="key in wb.currentRole.value.kpiOrder" :key="key">
      <button v-if="key === 'tasks'" type="button" @click="wb.goto('todo', 'today')">
        <span>今日待办</span><strong>{{ wb.openTodayTasks.value.length }} 项</strong>
        <small>已完成 {{ review.completed.length + review.finishedElsewhere.length }} 项 · 逾期 {{ wb.overdueCount.value }} 项</small>
      </button>
      <button v-else-if="key === 'focus'" type="button" @click="wb.goto('study')">
        <span>今日专注</span><strong>{{ wb.studyTodayMinutes.value }} 分钟</strong>
        <small>近 7 天累计 {{ rhythm.studyTotalMin }} 分钟</small>
      </button>
      <button v-else-if="key === 'ledger'" type="button" @click="wb.goto('ledger')">
        <span>本月支出</span><strong>¥{{ summary.expense.toFixed(2) }}</strong>
        <small>预算 ¥{{ wb.monthlyBudget.value }} · 已用 {{ budget.rawPct }}%</small>
      </button>
      <button v-else-if="key === 'shift'" type="button" @click="wb.goto('habits')">
        <span>今日饮水</span><strong>{{ wb.waterTodayMl.value }} ml</strong>
        <small>{{ wb.stepsToday.value.toLocaleString() }} 步 · 习惯 {{ wb.habitToday.value.done }}/{{ wb.habitToday.value.total }}</small>
      </button>
    </template>
  </section>
  <section v-else-if="kind === 'ledger'" class="panel glass rim card">
    <div class="panel-head">
      <h2 class="panel-title"><img :src="asset('assets/icons/wallet.svg')" alt="" />本月收支</h2>
      <button class="btn btn-text" type="button" @click="wb.goto('ledger')">账本明细</button>
    </div>
    <dl class="month-grid">
      <div><dt>收入</dt><dd>¥{{ summary.income.toFixed(2) }}</dd></div>
      <div><dt>支出</dt><dd>¥{{ summary.expense.toFixed(2) }}</dd></div>
      <div><dt>结余</dt><dd>¥{{ summary.balance.toFixed(2) }}</dd></div>
    </dl>
    <div class="budget">
      <span>月预算 ¥{{ wb.monthlyBudget.value }} · 已用 {{ budget.rawPct }}%</span>
      <i><b :style="{ width: `${budget.percent}%` }" :class="`is-${budget.status}`"></b></i>
    </div>
  </section>
  <section v-else-if="kind === 'rhythm'" class="panel glass rim card">
    <div class="panel-head">
      <h2 class="panel-title"><img :src="asset('assets/icons/activity.svg')" alt="" />近 7 天趋势</h2>
      <button class="btn btn-text" type="button" @click="wb.goto('study')">专注记录</button>
    </div>
    <dl>
      <div><dt><button class="sport-link" type="button" @click="wb.goto('sport')">运动次数</button></dt><dd>{{ rhythm.sportCount }}<small>次</small></dd></div>
      <div><dt>累计专注</dt><dd>{{ rhythm.studyTotalMin }}<small>分钟</small></dd></div>
      <div><dt>完成事项</dt><dd>{{ rhythm.doneCount }}<small>项</small></dd></div>
    </dl>
    <svg v-if="spark" viewBox="0 0 280 52" preserveAspectRatio="none" role="img" :aria-label="spark.label">
      <defs>
        <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--brand)" stop-opacity=".26" />
          <stop offset="100%" stop-color="var(--brand)" stop-opacity="0" />
        </linearGradient>
      </defs>
      <polygon :points="`${spark.line} 278,52 2,52`" fill="url(#sparkFill)" />
      <polyline :points="spark.line" fill="none" stroke="var(--brand)" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
    </svg>
  </section>
  <section v-else-if="kind === 'review'" class="panel glass rim card review-card">
    <div class="panel-head">
      <h2 class="panel-title"><img :src="asset('assets/icons/clipboard-list.svg')" alt="" />今日复盘</h2>
      <button class="btn btn-text" type="button" @click="wb.goto('standup')">生成日报</button>
    </div>
    <dl v-if="!review.empty || wb.studyTodayMinutes.value">
      <div><dt>已完成</dt><dd>{{ review.completed.length + review.finishedElsewhere.length }}<small>项</small></dd></div>
      <div><dt>今日未完成</dt><dd>{{ review.open.length }}<small>项</small></dd></div>
      <div><dt>已专注</dt><dd>{{ wb.studyTodayMinutes.value }}<small>分钟</small></dd></div>
    </dl>
    <p v-else>完成任务或开启专注后，在这里回顾今天的进展。</p>
    <p v-if="review.habits.length">今日习惯 {{ review.habitsDone }}/{{ review.habits.length }}</p>
  </section>
</template>

<style scoped>
.kpi-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); padding: var(--s2); }
.kpi-strip button {
  display: grid; gap: var(--s1); text-align: left; color: var(--ink-soft); padding: var(--s3);
  background: transparent; border: 0; border-radius: var(--radius-control); overflow-wrap: anywhere;
}
.kpi-strip button:is(:focus-visible, :hover) { background: var(--brand-pale); }
.kpi-strip strong { color: var(--ink); font-size: var(--text-lg); font-variant-numeric: tabular-nums; }
.kpi-strip small { margin: 0; }
.sport-link { background: none; border: 0; color: var(--brand-deep); padding: 0; }
.sport-link:hover { text-decoration: underline; }
@container workbench (max-width: 740px) {
  .kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .kpi-strip button { padding: var(--s2); }
  .kpi-strip strong { font-size: var(--text-md); }
}
dl { margin: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s2); }
dl div { display: grid; gap: var(--s1); }
dt, .budget, p, small { font-size: var(--text-meta); color: var(--muted); }
dd { margin: 0; font: 650 var(--text-lg)/1.3 var(--font-numeric); overflow-wrap: anywhere; }
small { margin-left: var(--s1); font-weight: 500; }
.month-grid dd { font-size: var(--text-body); }
.budget, dl + p, svg { margin-top: var(--s3); }
.budget i { display: block; margin-top: 6px; height: 5px; border-radius: 5px; background: var(--surface-soft); }
.budget b { display: block; height: 100%; background: var(--brand); border-radius: inherit; }
.budget .is-warning { background: var(--amber); }
.budget .is-over { background: var(--coral); }
svg { display: block; width: 100%; height: 42px; }
@container home-card (max-width: 370px) {
  .month-grid { grid-template-columns: minmax(0, 1fr); }
  .month-grid div { display: flex; justify-content: space-between; }
}
</style>
