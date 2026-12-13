<script setup>
import { computed, ref } from 'vue';
import { useWorkbench } from '../../composables/useWorkbench.js';
import { asset } from '../../lib/assets.js';
import { burstFrom } from '../../lib/effects.js';
import { taskCompletionDay } from '../../../js/review.js';

const emit = defineEmits(['new-task']);
const wb = useWorkbench();
const tasks = wb.openTodayTasks;
const limit = ref(6);
const done = computed(() => wb.state.todos.filter(task => taskCompletionDay(task) === wb.todayStr.value).length);
const shownTasks = computed(() => tasks.value.slice(0, limit.value).map(task => {
  const steps = wb.getSubtasks(task.id);
  const frequency = wb.getTaskRecurrence(task.id);
  const overdue = task.date && task.date < wb.todayStr.value;
  return {
    task,
    overdue,
    time: overdue ? `逾期 ${task.date.slice(5)}` : task.time || '今天',
    priority: { high: '高优', medium: '中优', low: '低优' }[task.priority] || '中优',
    subtask: steps.length ? `${steps.filter(s => s.done).length}/${steps.length}` : '',
    recurrence: frequency === 'none' ? '' : wb.RECURRENCE_LABELS[frequency]
  };
}));

function completeTask(task, event) {
  if (wb.toggleTodo(task.id)) burstFrom(event.currentTarget);
}
</script>

<template>
  <section class="panel glass rim card tasks-panel">
    <div class="panel-head">
      <h2 class="panel-title">
        <img :src="asset('assets/icons/list-checks.svg')" alt="" />今日任务清单
        <span class="badge badge-brand numeric" :aria-label="`${tasks.length} 项待办`">{{ tasks.length }}</span>
      </h2>
      <div class="panel-actions">
        <button class="btn btn-text" type="button" @click="wb.goto('todo', 'all')">全部任务</button>
        <button v-if="tasks.length" type="button" class="btn btn-soft btn-sm add-task" aria-label="新建任务" @click="emit('new-task')">
          <img :src="asset('assets/icons/plus.svg')" alt="" /><span>新建任务</span>
        </button>
      </div>
    </div>
    <div v-if="!tasks.length" class="empty">
      <span class="empty-art" aria-hidden="true"><img :src="asset('assets/icons/circle-check.svg')" alt="" /></span>
      <div>
        <strong>{{ done ? '今日任务已清空' : '暂无今日待办' }}</strong>
        <p>{{ done ? `今天已完成 ${done} 项` : '写下今天要做的第一件事' }}</p>
      </div>
      <button class="btn btn-soft btn-sm" type="button" @click="emit('new-task')">
        <img :src="asset('assets/icons/plus.svg')" alt="" />新建任务
      </button>
    </div>
    <template v-else>
      <div v-if="done || wb.overdueCount.value" class="progress-caption">
        <span v-if="done">已完成 {{ done }} 项</span>
        <span v-if="wb.overdueCount.value" class="overdue">{{ wb.overdueCount.value }} 项逾期</span>
        <span v-if="done" class="progress"><i :style="{ width: `${done * 100 / (done + tasks.length)}%` }"></i></span>
      </div>
      <TransitionGroup name="list-anim" tag="div" class="agenda">
        <article v-for="{ task, time, overdue, priority, subtask, recurrence } in shownTasks" :key="task.id" class="agenda-row">
          <button
            class="agenda-check" type="button" :aria-label="`完成${task.text}`" :aria-pressed="task.done"
            @click="completeTask(task, $event)"
          ><span><img :src="asset('assets/icons/check.svg')" alt="" /></span></button>
          <div class="agenda-copy">
            <strong>{{ task.text }}</strong>
            <small>
              <span class="priority"><i :class="task.priority"></i>{{ priority }}</span>
              <span>{{ task.tag || '个人计划' }}</span>
              <span v-if="subtask">子步骤 {{ subtask }}</span>
              <span v-if="recurrence"><img class="inline-mini-icon" :src="asset('assets/icons/repeat.svg')" alt="" /> {{ recurrence }}</span>
            </small>
          </div>
          <time class="agenda-time" :class="{ overdue }">{{ time }}</time>
          <div class="agenda-actions">
            <button class="btn-icon" type="button" title="绑定为当前专注任务" :aria-label="`专注${task.text}`" @click="wb.linkTaskToFocus(task.id, true)">
              <img :src="asset('assets/icons/play.svg')" alt="" />
            </button>
            <button class="btn-icon" type="button" title="编辑任务与子步骤" :aria-label="`编辑${task.text}`" @click="emit('new-task', task)">
              <img :src="asset('assets/icons/pencil.svg')" alt="" />
            </button>
            <button class="btn-icon is-danger" type="button" title="删除任务" :aria-label="`删除${task.text}`" @click="wb.deleteTodo(task.id)">
              <img :src="asset('assets/icons/trash.svg')" alt="" />
            </button>
          </div>
        </article>
      </TransitionGroup>
      <button v-if="tasks.length > limit" class="btn btn-text more" type="button" @click="limit += 6">
        再看 {{ Math.min(6, tasks.length - limit) }} 项（剩余 {{ tasks.length - limit }} 项）
      </button>
    </template>
  </section>
</template>

<style scoped>
.tasks-panel { border-top-color: color-mix(in srgb, var(--brand) 45%, var(--line)); }
.panel-actions { column-gap: var(--s3); }
.empty {
  display: flex; flex-direction: row; justify-content: flex-start; text-align: left;
  gap: var(--s3); max-width: none; padding: var(--s4);
  background: color-mix(in srgb, var(--brand-pale) 62%, transparent);
}
.empty-art { width: 36px; height: 36px; flex: none; border-radius: 50%; background: var(--surface); }
.empty-art img { width: 20px; height: 20px; opacity: .75; }
.empty p { font-size: var(--text-meta); }
.empty button { margin-left: auto; }
.progress-caption, .agenda-time, .agenda-copy small {
  font-size: var(--text-meta); color: var(--muted); font-variant-numeric: tabular-nums;
}
.progress-caption { display: flex; align-items: center; gap: var(--s3); padding-bottom: var(--s2); }
.progress { flex: 1; height: 4px; border-radius: 4px; background: var(--surface-soft); }
.progress i { display: block; height: 100%; border-radius: inherit; background: var(--brand); }
.agenda-row {
  display: grid; grid-template-columns: 36px minmax(0, 1fr) auto auto;
  align-items: center; column-gap: var(--s3); padding-block: 10px; overflow-wrap: anywhere;
}
.agenda-row + .agenda-row { border-top: 1px solid var(--line); }
.agenda-row:first-child { padding-top: var(--s1); }
.agenda-row:last-child { padding-bottom: 0; }
.agenda-check {
  display: grid; place-items: center; width: 36px; height: 36px; background: none;
  padding: 0; border: 0; border-radius: var(--radius-control);
}
.agenda-check span {
  width: 22px; height: 22px; padding: 3px; border: 1.5px solid var(--line-strong); border-radius: 7px;
}
.agenda-check img { opacity: 0; }
.agenda-check:is(:hover, :focus-visible, [aria-pressed="true"]) span { border-color: var(--brand); background: var(--brand-pale); }
.agenda-check:is(:hover, :focus-visible, [aria-pressed="true"]) img { opacity: 1; }
.agenda-copy strong { font-size: var(--text-body); font-weight: 650; }
.agenda-copy small { display: flex; flex-wrap: wrap; gap: 2px 10px; margin-top: 2px; }
.priority { display: inline-flex; align-items: center; gap: 5px; }
.priority i { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); }
.priority .high { background: var(--coral); }
.priority .low { background: var(--brand); }
.overdue { color: var(--coral); font-weight: 600; }
.agenda-actions { display: flex; }
.agenda-actions .btn-icon { width: 34px; height: 34px; flex-basis: 34px; }
.agenda-actions img { width: 15px; height: 15px; }
.more { display: flex; margin: var(--s2) auto 0; }
@container home-card (max-width: 500px) {
  .agenda-row { grid-template-columns: 36px minmax(0, 1fr) auto; column-gap: var(--s1); }
  .agenda-copy { grid-column: 2 / -1; }
  .agenda-time { grid-column: 2; }
  .agenda-actions .btn-icon { width: 38px; height: 38px; flex-basis: 38px; }
  .empty { padding: var(--s3); gap: var(--s2); }
  .empty-art { display: none; }
  .add-task span { display: none; }
  .add-task { min-height: 36px; padding: 0 10px; }
}
@container home-card (max-width: 340px) {
  .panel-title img { display: none; }
  .panel-actions { gap: var(--s1); }
  .empty { flex-wrap: wrap; }
  .empty p { display: none; }
}
</style>
