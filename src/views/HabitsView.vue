<script setup>
import { computed, reactive, ref } from 'vue';
import { asset } from '../lib/assets.js';
import { useWorkbench } from '../composables/useWorkbench.js';
import { useEntityPrefill, preventRepeatedSubmit } from '../composables/useEntityPrefill.js';
import { HABIT_ICONS, isDone, streakOf, recentDays } from '../../js/habits.js';
import ProgressRing from '../components/ProgressRing.vue';

const wb = useWorkbench();

const customWater = ref('');
const stepInput = ref('');
const waterError = ref('');
const stepsError = ref('');
const habitError = ref('');

const waterField = useEntityPrefill(wb, 'water', ({ ml }) => {
  waterError.value = '';
  if (ml != null || customWater.value === '') customWater.value = String(ml ?? 250);
});
const stepsField = useEntityPrefill(wb, 'steps', ({ steps }) => {
  stepsError.value = '';
  if (steps != null) stepInput.value = String(steps);
});

const weekData = computed(() => {
  const out = [];
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(wb.nowDate.value);
    d.setDate(d.getDate() - offset);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const water = (wb.state.water[key] || []).reduce((s, i) => s + i.ml, 0);
    const steps = wb.state.steps[key] || 0;
    out.push({
      key,
      label: d.toLocaleDateString('zh-CN', { weekday: 'short' }),
      water,
      steps,
      done: water >= wb.state.settings.waterGoal * 0.7 && steps >= wb.state.settings.stepGoal * 0.7,
      today: offset === 0
    });
  }
  return out;
});

function addCustomWater() {
  waterError.value = '';
  const raw = String(customWater.value ?? '').trim();
  const ml = Number(raw);
  if (!raw || !Number.isInteger(ml) || ml < 1 || ml > 5000) {
    waterError.value = '请输入 1–5000 之间的整数毫升数';
    return;
  }
  if (wb.addWater(ml)) customWater.value = '';
}
function saveSteps() {
  stepsError.value = '';
  const raw = String(stepInput.value ?? '').trim();
  const num = Number(raw);
  if (!raw || !Number.isInteger(num) || num < 0 || num > 200000) {
    stepsError.value = '请输入 0–200000 之间的整数步数';
    return;
  }
  if (wb.updateSteps(num)) stepInput.value = '';
}

/* ---------------- 习惯打卡 ---------------- */
const formOpen = ref(false);
const draft = reactive({ name: '', icon: 'leaf', target: 1 });

function toggleHabitForm() {
  formOpen.value = !formOpen.value;
  habitError.value = '';
  if (formOpen.value) Object.assign(draft, { name: '', icon: 'leaf', target: 1 });
}

function saveHabit() {
  habitError.value = '';
  const clean = draft.name.trim();
  if (!clean) {
    habitError.value = '请输入习惯名称';
    return;
  }
  if (clean.length > 24) {
    habitError.value = '习惯名称最多 24 个字';
    return;
  }
  const target = Number(draft.target);
  if (!Number.isInteger(target) || target < 1 || target > 10) {
    habitError.value = '每日目标需为 1–10 次的整数';
    return;
  }
  if (wb.addHabit({ name: clean, icon: draft.icon, target })) {
    formOpen.value = false;
    Object.assign(draft, { name: '', icon: 'leaf', target: 1 });
  }
}

function onHabitClick(habit) {
  if (isHabitDone(habit)) {
    wb.uncheckHabitToday(habit.id);
  } else {
    wb.checkInHabit(habit.id);
  }
}

function removeHabit(habit) {
  wb.askConfirm({
    title: '删除习惯',
    message: `确认删除习惯「${habit.name}」？历史打卡记录会一起移除，删除后可短暂撤销。`,
    confirmText: '删除习惯',
    danger: true,
    onConfirm: () => wb.deleteHabit(habit.id)
  });
}

function isHabitDone(habit) { return isDone(habit, wb.todayStr.value); }
function partialOf(habit) { return habit.log?.[wb.todayStr.value] || 0; }
function weekOf(habit) { return recentDays(habit, 7, wb.todayStr.value); }
function streakText(habit) {
  const n = streakOf(habit, wb.todayStr.value);
  if (!n) return '还没开始';
  return `${n} 天连续`;
}
</script>

<template>
  <div class="page-shell">
    <header class="page-head">
      <div>
        <h1>生活习惯</h1>
        <p class="sub">记录每日饮水、步数与日常习惯打卡。</p>
      </div>
      <button class="btn btn-soft" type="button" @click="wb.goto('calendar')">
        <img :src="asset('assets/icons/bell.svg')" alt="" />设置提醒
      </button>
    </header>

    <div class="habit-columns">
      <!-- 饮水 -->
      <section class="panel glass rim habit-panel">
        <div class="panel-head">
          <h2 class="panel-title">每日饮水</h2>
          <span class="badge">今天</span>
        </div>
        <div class="habit-main">
          <ProgressRing :percent="wb.waterPercent.value" :size="64" />
          <p class="habit-value numeric">
            <strong>{{ wb.waterTodayMl.value }}</strong>
            <span>/ {{ wb.state.settings.waterGoal }} ml</span>
          </p>
        </div>
        <div class="habit-track"><i :style="{ transform: `scaleX(${wb.waterPercent.value / 100})` }"></i></div>
        <div class="water-buttons">
          <button class="btn btn-soft btn-sm" type="button" @click="wb.addWater(150)">+150 ml</button>
          <button class="btn btn-soft btn-sm" type="button" @click="wb.addWater(250)">+250 ml</button>
          <button class="btn btn-soft btn-sm" type="button" @click="wb.addWater(500)">+500 ml</button>
          <button class="btn btn-ghost btn-sm" type="button" @click="wb.undoWater()">
            <img :src="asset('assets/icons/rotate-ccw.svg')" alt="" />撤销
          </button>
        </div>
        <form class="custom-water" novalidate @submit.prevent="addCustomWater">
          <input ref="waterField" v-model="customWater" class="input numeric" :class="{ 'is-invalid': waterError }" type="number" min="1" max="5000" step="1" inputmode="numeric" placeholder="自定义 ml，如 350"
            aria-label="饮水量（毫升）" @keydown.enter="preventRepeatedSubmit" @input="waterError = ''" />
          <button class="btn btn-primary btn-sm" type="submit">记录</button>
        </form>
        <p v-if="waterError" class="field-error">{{ waterError }}</p>
        <p class="tiny">每次记录累加到当天；撤销仅移除最近一次记录。</p>
      </section>

      <!-- 步数 -->
      <section class="panel glass rim habit-panel">
        <div class="panel-head">
          <h2 class="panel-title">每日总步数</h2>
          <button class="btn btn-text btn-sm" type="button" @click="wb.goto('sport')">
            单次运动<img :src="asset('assets/icons/arrow-up-right.svg')" alt="" />
          </button>
        </div>
        <div class="habit-main">
          <ProgressRing :percent="wb.stepsPercent.value" tone="violet" :size="64" />
          <p class="habit-value numeric">
            <strong>{{ wb.stepsToday.value }}</strong>
            <span>/ {{ wb.state.settings.stepGoal }} 步</span>
          </p>
        </div>
        <div class="habit-track"><i :style="{ transform: `scaleX(${wb.stepsPercent.value / 100})` }"></i></div>
        <form class="custom-water" novalidate @submit.prevent="saveSteps">
          <input ref="stepsField" v-model="stepInput" class="input numeric" :class="{ 'is-invalid': stepsError }" type="number" min="0" max="200000" step="1" inputmode="numeric" placeholder="今天的累计步数，如 6000"
            aria-label="今日总步数" @keydown.enter="preventRepeatedSubmit" @input="stepsError = ''" />
          <button class="btn btn-primary btn-sm" type="submit">更新</button>
        </form>
        <p v-if="stepsError" class="field-error">{{ stepsError }}</p>
        <p class="tiny">保存后覆盖当天总步数，不累加。运动时长与距离单独记录。</p>
      </section>
    </div>

    <!-- 习惯打卡 -->
    <section class="panel glass rim">
      <div class="panel-head">
        <h2 class="panel-title">习惯打卡</h2>
        <div class="panel-actions">
          <span v-if="wb.habits.value.length" class="panel-sub numeric">
            今日 {{ wb.habitToday.value.done }}/{{ wb.habitToday.value.total }}
          </span>
          <button class="btn btn-soft btn-sm" type="button" @click="toggleHabitForm">
            <img :src="asset('assets/icons/plus.svg')" alt="" />{{ formOpen ? '收起' : '添加习惯' }}
          </button>
        </div>
      </div>

      <form v-if="formOpen" class="habit-form" novalidate @submit.prevent="saveHabit">
        <label class="field">
          <span>习惯名称</span>
          <input v-model="draft.name" class="input" :class="{ 'is-invalid': habitError }" :maxlength="24" placeholder="例如：早起、读书 30 分、不熬夜" @input="habitError = ''" />
        </label>
        <label class="field">
          <span>每天目标次数</span>
          <input v-model.number="draft.target" class="input numeric" type="number" min="1" max="10" step="1" @input="habitError = ''" />
        </label>
        <div class="field habit-icon-field">
          <span>图标</span>
          <div class="icon-picks">
            <button
              v-for="ic in HABIT_ICONS"
              :key="ic"
              type="button"
              class="icon-pick"
              :class="{ 'is-active': draft.icon === ic }"
              :aria-label="ic"
              :aria-pressed="draft.icon === ic"
              @click="draft.icon = ic"
            >
              <img :src="asset(`assets/icons/${ic}.svg`)" alt="" />
            </button>
          </div>
        </div>
        <button class="btn btn-primary" type="submit">保存习惯</button>
        <p v-if="habitError" class="field-error habit-form-error">{{ habitError }}</p>
      </form>

      <div v-if="!wb.habits.value.length" class="empty">
        <span class="empty-art" aria-hidden="true"><img :src="asset('assets/icons/leaf.svg')" alt="" /></span>
        <strong>还没有习惯</strong>
        <p>添加一个想坚持的习惯，每天点一下打卡，连续天数会自动累计。</p>
      </div>

      <TransitionGroup v-else name="list-anim" tag="ul" class="habit-list">
        <li v-for="habit in wb.habits.value" :key="habit.id" class="habit-row">
          <button
            class="habit-check"
            type="button"
            :class="{ 'is-done': isHabitDone(habit), 'is-partial': partialOf(habit) > 0 }"
            :title="isHabitDone(habit) ? '点击取消今日打卡' : '打卡'"
            :aria-label="isHabitDone(habit) ? `取消今日打卡 ${habit.name}` : `打卡 ${habit.name}`"
            :aria-pressed="isHabitDone(habit)"
            @click="onHabitClick(habit)"
          >
            <img :src="asset('assets/icons/check.svg')" alt="" />
          </button>

          <span class="habit-icon"><img :src="asset(`assets/icons/${habit.icon}.svg`)" alt="" /></span>

          <div class="habit-copy">
            <strong>{{ habit.name }}</strong>
            <small class="numeric">
              <template v-if="habit.target > 1">{{ partialOf(habit) }}/{{ habit.target }} · </template>
              {{ streakText(habit) }}
            </small>
          </div>

          <div class="habit-week" :aria-label="`${habit.name} 近 7 天`">
            <i
              v-for="d in weekOf(habit)"
              :key="d.day"
              class="habit-day"
              :class="{ 'is-done': d.done, 'is-partial': !d.done && d.count > 0, 'is-today': d.day === wb.todayStr.value }"
              :title="`${d.day} · ${d.count}`"
            ></i>
          </div>

          <button class="btn-icon is-danger habit-del" type="button" :aria-label="`删除 ${habit.name}`" @click="removeHabit(habit)">
            <img :src="asset('assets/icons/trash.svg')" alt="" />
          </button>
        </li>
      </TransitionGroup>
    </section>

    <!-- 近 7 天 -->
    <section class="panel glass rim">
      <div class="panel-head">
        <h2 class="panel-title">近 7 天习惯记录</h2>
        <span class="panel-sub">每日饮水与步数汇总</span>
      </div>
      <div class="week-days">
        <div v-for="day in weekData" :key="day.key" class="week-day" :class="{ today: day.today, done: day.done }">
          <i class="week-dot" aria-hidden="true"></i>
          <span>{{ day.label }}</span>
          <small>{{ day.steps }} 步</small>
          <small>{{ day.water }} ml</small>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.habit-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--shell-gap); }
.habit-panel { display: flex; flex-direction: column; }
.habit-main { display: flex; align-items: center; gap: 16px; margin: 8px 0 16px; }
.habit-value { display: flex; align-items: baseline; gap: 7px; flex-wrap: wrap; }
.habit-value strong { font-size: var(--text-hero); font-weight: 800; letter-spacing: -.03em; }
.habit-value span { font-size: var(--text-body); color: var(--muted); }
.habit-track { height: 6px; border-radius: 99px; background: var(--line); overflow: hidden; margin-bottom: 16px; }
.habit-track i { display: block; width: 100%; height: 100%; border-radius: 99px; background: linear-gradient(90deg, var(--brand), var(--lime)); transform-origin: left center; transition: transform var(--motion-slow) var(--ease-out); }
.water-buttons { display: flex; flex-wrap: wrap; gap: 7px; margin-bottom: 12px; }
.custom-water { display: flex; gap: 8px; }
.custom-water .input { flex: 1; min-width: 0; }
.tiny { margin-top: 10px; font-size: var(--text-sm); color: var(--muted); line-height: 1.6; }

.week-days { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 8px; }
.week-day {
  display: flex; flex-direction: column; align-items: center; gap: 4px;
  padding: 14px 6px; border: 1px solid var(--line); border-radius: var(--radius-control);
  background: var(--surface-soft);
}
.week-day.today { border-color: var(--brand); background: var(--brand-pale); }
.week-dot { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--line-strong); background: var(--surface); margin-bottom: 2px; }
.week-day.done .week-dot { border-color: var(--brand); background: var(--brand); box-shadow: inset 0 0 0 3px var(--surface); }
.week-day span { font-size: var(--text-meta); font-weight: 600; color: var(--ink-soft); }
.week-day small { font-size: var(--text-meta); color: var(--muted); white-space: nowrap; }

/* ---------- 习惯打卡 ---------- */
.habit-form {
  display: grid; grid-template-columns: minmax(0, 2fr) auto auto; gap: 12px;
  align-items: end; margin-bottom: 16px; padding-bottom: 16px;
  border-bottom: 1px solid var(--line);
}
.habit-form-error { grid-column: 1 / -1; margin-top: 0; }
.habit-icon-field { min-width: 0; }
.icon-picks { display: flex; gap: 4px; flex-wrap: wrap; }
.icon-pick {
  width: 34px; height: 34px; display: grid; place-items: center;
  border: 1px solid var(--line); border-radius: 9px;
  background: var(--surface); transition: border-color var(--motion-fast), background-color var(--motion-fast);
}
.icon-pick img { width: 16px; height: 16px; opacity: .6; }
.icon-pick:hover { border-color: var(--line-strong); }
.icon-pick.is-active { border-color: var(--brand); background: var(--brand-pale); }
.icon-pick.is-active img { opacity: 1; }

.habit-list {
  list-style: none; margin: 0; padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr));
  gap: 8px;
  align-items: start;
  position: relative;
}
.habit-row {
  display: grid; grid-template-columns: 34px 30px minmax(0, 1fr) auto auto;
  align-items: center; gap: 12px; padding: 10px 12px;
  border: 1px solid var(--line); border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--surface) 58%, transparent);
  transition: border-color var(--motion-fast), background-color var(--motion-fast);
}
.habit-row:hover { border-color: color-mix(in srgb, var(--brand) 24%, var(--line)); background: color-mix(in srgb, var(--surface) 80%, transparent); }

.habit-check {
  width: 34px; height: 34px; display: grid; place-items: center; padding: 0;
  border: 1px solid var(--line-strong); border-radius: 10px; background: var(--surface);
  transition: background-color var(--motion-fast), border-color var(--motion-fast), transform var(--motion-fast) var(--ease-spring);
}
.habit-check img { width: 15px; height: 15px; opacity: 0; transition: opacity var(--motion-fast); }
.habit-check:hover { border-color: var(--brand); background: var(--brand-pale); transform: scale(1.05); }
.habit-check.is-partial { border-color: var(--brand); background: color-mix(in srgb, var(--brand-pale) 60%, var(--surface)); }
.habit-check.is-done { background: var(--cta-bg); border-color: var(--cta-bg); }
.habit-check.is-done img { opacity: 1; filter: brightness(0) invert(1); }

.habit-icon { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; background: var(--surface-soft); }
.habit-icon img { width: 17px; height: 17px; opacity: .66; }

.habit-copy { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.habit-copy strong { font-size: var(--text-body); font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.habit-copy small { font-size: var(--text-2xs); color: var(--muted); }

.habit-week { display: flex; gap: 4px; }
.habit-day {
  width: 12px; height: 12px; border-radius: 3px;
  border: 1px solid var(--line-strong); background: var(--surface);
}
.habit-day.is-partial { background: color-mix(in srgb, var(--brand) 38%, var(--surface)); border-color: color-mix(in srgb, var(--brand) 50%, var(--line)); }
.habit-day.is-done { background: var(--brand); border-color: var(--brand); }
.habit-day.is-today { box-shadow: 0 0 0 2px color-mix(in srgb, var(--brand) 26%, transparent); }

.habit-del { opacity: 0; transition: opacity var(--motion-fast); }
@media (hover: hover) {
  .habit-row:hover .habit-del, .habit-row:focus-within .habit-del { opacity: 1; }
}
@media (hover: none) {
  .habit-del { opacity: 1; }
}

@container workbench (max-width: 820px) {
  .habit-columns { grid-template-columns: minmax(0, 1fr); }
  .habit-form { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 900px) {
  .habit-columns { grid-template-columns: minmax(0, 1fr); }
  .habit-form { grid-template-columns: minmax(0, 1fr); }
  .habit-row { grid-template-columns: 34px 30px minmax(0, 1fr) auto; }
  .habit-week { display: none; }
}

@media (max-width: 620px) {
  .week-days { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .habit-value strong { font-size: var(--text-h1); }
}
</style>
