import { isValidRoleId } from './roles.js';

// Only the explicit full bundle includes the v1 companion; business JSON stays portable.
export const EXT_STORAGE_KEY = 'lime-workbench-ext-v1';

function defaults() {
  return {
    monthlyBudget: 3000, breakMinutes: 5, subtasks: {}, recurrence: {}, monthlyAnchors: {}, successors: {},
    reportArchive: [], hiddenBlocks: [], confirmedMonthlyBills: {}, skippedMonthlyBills: {},
    roleId: 'general', roleChosen: false, roleLinksSeeded: false, showAllModules: false,
    linkMeta: {}, noteMeta: {}, projects: []
  };
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function projectOf(p) {
  // Legacy writers allowed more than 40 milestones. Limit new additions, not recovery.
  if (!record(p) || typeof p.id !== 'string' || !p.id || typeof p.name !== 'string' || !p.name.trim() ||
      !Array.isArray(p.milestones) ||
      !p.milestones.every(m => record(m) && typeof m.id === 'string' && typeof m.text === 'string' && m.text.trim())) {
    throw new Error('项目或里程碑格式无效');
  }
  return {
    id: p.id, name: p.name.trim().slice(0, 80),
    mode: ['milestone', 'client', 'course'].includes(p.mode) ? p.mode : 'milestone',
    status: ['active', 'done', 'paused'].includes(p.status) ? p.status : 'active',
    meta: String(p.meta || '').slice(0, 100), target: String(p.target || '').slice(0, 140),
    amount: Number.isFinite(p.amount) ? Math.max(0, p.amount) : 0,
    paidRecorded: Boolean(p.paidRecorded), paidAt: Number(p.paidAt) || 0,
    deadline: /^\d{4}-\d{2}-\d{2}$/.test(p.deadline) ? p.deadline : '',
    milestones: p.milestones.map(m => ({ id: m.id, text: m.text.slice(0, 120), done: Boolean(m.done) })),
    createdAt: Number(p.createdAt) || 0, updatedAt: Number(p.updatedAt) || 0
  };
}

export function decodeExtensions(data) {
  if (!record(data) || (data.version != null && data.version !== 1)) throw new Error('扩展记录版本或格式无效');
  const result = defaults();
  for (const key of Object.keys(data)) {
    if (key !== 'version' && !Object.hasOwn(result, key)) throw new Error('未知扩展字段');
    result[key] = data[key];
  }
  for (const field of ['subtasks', 'recurrence', 'monthlyAnchors', 'successors', 'confirmedMonthlyBills', 'skippedMonthlyBills', 'linkMeta', 'noteMeta']) {
    if (!record(result[field])) throw new Error('扩展记录格式无效');
  }
  if (!Array.isArray(result.hiddenBlocks) || !Array.isArray(result.reportArchive) ||
      !result.reportArchive.every(record) || Object.values(result.subtasks).some(list =>
        !Array.isArray(list) || !list.every(item => record(item) && typeof item.text === 'string')) ||
      !Object.values(result.confirmedMonthlyBills).every(Array.isArray) ||
      !Object.values(result.skippedMonthlyBills).every(Array.isArray)) throw new Error('扩展记录格式无效');

  if (!Array.isArray(result.projects) || result.projects.length > 80 || !Object.values(result.linkMeta).every(record) ||
      !Object.values(result.noteMeta).every(record)) throw new Error('项目或元数据格式无效');
  result.projects = result.projects.map(projectOf);
  if (new Set(result.projects.map(p => p.id)).size !== result.projects.length) throw new Error('项目编号重复');
  result.roleId = isValidRoleId(result.roleId) ? result.roleId : 'general';
  for (const key of ['roleChosen', 'roleLinksSeeded', 'showAllModules']) result[key] = Boolean(result[key]);
  result.linkMeta = Object.fromEntries(Object.entries(result.linkMeta).map(([key, item]) => [key, {
    category: String(item.category || '通用效率').slice(0, 24), desc: String(item.desc || '').slice(0, 120),
    pinned: Boolean(item.pinned), visits: Math.max(0, Number(item.visits) || 0), lastVisitedAt: Math.max(0, Number(item.lastVisitedAt) || 0)
  }]));
  result.noteMeta = Object.fromEntries(Object.entries(result.noteMeta).map(([key, item]) => [key, {
    folder: String(item.folder || '工作复盘').slice(0, 24), pinned: Boolean(item.pinned)
  }]));
  const budget = Number(result.monthlyBudget);
  const mins = Number(result.breakMinutes);
  result.monthlyBudget = budget >= 100 && budget <= 10_000_000 ? budget : 3000;
  result.breakMinutes = Number.isInteger(mins) && mins >= 1 && mins <= 120 ? mins : 5;
  result.hiddenBlocks = result.hiddenBlocks.filter(id => typeof id === 'string');
  result.reportArchive = result.reportArchive.slice(0, 60).map(item => {
    const doneCount = Number(item.doneCount ?? item.stats?.done) || 0;
    const doingCount = Number(item.doingCount ?? item.stats?.doing) || 0;
    const focusMinutes = Number(item.focusMinutes ?? item.stats?.focus) || 0;
    return { ...item, doneCount, doingCount, focusMinutes,
      stats: { done: doneCount, doing: doingCount, focus: focusMinutes } };
  });
  return result;
}

export function createExtensionStore(storage) {
  let snapshot;
  let current = defaults();
  let blocked = false;

  function refresh() {
    const raw = storage.getItem(EXT_STORAGE_KEY);
    if (raw === snapshot) return false;
    snapshot = raw;
    try {
      current = raw === null ? defaults() : decodeExtensions(JSON.parse(raw));
      blocked = false;
    } catch {
      // An unsupported or broken record is not an empty one. Only explicit reset can replace it.
      blocked = true;
    }
    return true;
  }
  try { refresh(); } catch { blocked = true; }

  function put(raw) {
    if (raw === null) storage.removeItem(EXT_STORAGE_KEY);
    else storage.setItem(EXT_STORAGE_KEY, raw);
  }

  function assertUnchanged() {
    if (!refresh()) return;
    const error = new Error('另一个页面更新了扩展记录，已同步，请重新操作');
    error.code = 'STORAGE_CONFLICT';
    throw error;
  }

  // Patches replace top-level fields without mutating the committed objects. localStorage
  // has no multi-key transaction: compensate on a failed main write, never over a newer writer.
  function write(patch, writeMain, reset = false) {
    assertUnchanged();
    if (blocked && !reset) throw new Error('扩展记录无法读取，未覆盖原数据');
    const next = reset ? defaults() : { ...current, ...patch };
    const encoded = reset ? null : JSON.stringify(next);
    if (encoded !== snapshot) put(encoded);
    try {
      writeMain();
    } catch (error) {
      if (encoded !== snapshot) {
        try {
          if (storage.getItem(EXT_STORAGE_KEY) === encoded) put(snapshot);
          refresh();
        } catch {
          blocked = true;
          throw new Error('保存失败，扩展记录未能回滚，请刷新并核对数据');
        }
      }
      throw error;
    }
    snapshot = encoded;
    current = next;
    blocked = false;
  }

  return { get current() { return current; }, get blocked() { return blocked; }, refresh, assertUnchanged, write };
}
