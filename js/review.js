// Daily review: what actually happened on a given day, assembled from existing records.
//
// READ-ONLY. Every number here is derived from data the app already stores (completed tasks,
// focus seconds, water entries, step totals, sport rows, habits). Nothing is estimated, and a
// day with no activity returns empty groups rather than a filled-in template.
//
// The point of the review is honesty about a finished day: what got done, what slipped, and
// how much time actually went to focus. It is not a score.

import { todayKey as dayKey } from './core.js';
import { minutesOn } from './focus-stats.js';
import { isDone } from './habits.js';

const MAX_TIMESTAMP = Date.UTC(2101, 0, 1);

/** Use the local completion day; legacy rows without a usable timestamp keep their schedule. */
export function taskCompletionDay(task) {
  if (!task.done) return '';
  const { completedAt } = task;
  return Number.isSafeInteger(completedAt) && completedAt >= 0 && completedAt <= MAX_TIMESTAMP
    ? dayKey(new Date(completedAt)) : task.date || '';
}

export function reviewFor(day, state) {
  const completed = [];
  const finishedElsewhere = [];
  const open = [];

  for (const task of state.todos || []) {
    const taskDay = task.done ? taskCompletionDay(task) : task.date;
    if (taskDay !== day) continue;
    const entry = { id: task.id, text: task.text, time: task.time || '' };
    if (!task.done) open.push(entry);
    else if (task.date === day) completed.push(entry);
    else finishedElsewhere.push(entry);
  }

  const water = (state.water?.[day] || []).reduce((sum, entry) => sum + Number(entry.ml || 0), 0);
  const steps = Number(state.steps?.[day] || 0);
  const sport = (state.sport || []).filter(r => r.date === day)
    .map(r => ({ id: r.id, type: r.type, minutes: r.minutes, distance: r.distance || 0 }));

  const habits = (state.habits || []).map(h => ({
    id: h.id,
    name: h.name,
    done: isDone(h, day),
    count: h.log?.[day] || 0,
    target: h.target || 1
  }));

  return {
    day,
    completed,
    finishedElsewhere,
    open,
    focusMinutes: minutesOn(state.study, day),
    water,
    steps,
    sport,
    habits,
    habitsDone: habits.filter(h => h.done).length,
    // Free-text note the user may keep for the day; stored under settings, so it survives
    // without a new state field.
    note: (state.reviewNotes || {})[day] || '',
    empty: completed.length === 0 && finishedElsewhere.length === 0 && open.length === 0 &&
      minutesOn(state.study, day) === 0 && water === 0 && steps === 0 && sport.length === 0
  };
}

/** A short, factual one-liner for the day — used as the heading of the review card. */
export function reviewHeadline(review) {
  const parts = [];
  if (review.completed.length + review.finishedElsewhere.length) {
    parts.push(`完成 ${review.completed.length + review.finishedElsewhere.length} 项`);
  }
  if (review.focusMinutes) parts.push(`专注 ${review.focusMinutes} 分钟`);
  if (review.habitsDone) parts.push(`习惯 ${review.habitsDone}/${review.habits.length}`);
  if (!parts.length) return '这一天没有记录';
  return parts.join(' · ');
}

export { dayKey as reviewDayKey };
