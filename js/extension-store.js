// Existing v1 companion to the main backup. Never put it in the business JSON export.
export const EXT_STORAGE_KEY = 'lime-workbench-ext-v1';

function defaults() {
  return {
    monthlyBudget: 3000, breakMinutes: 5, subtasks: {}, recurrence: {}, monthlyAnchors: {}, successors: {},
    reportArchive: [], hiddenBlocks: [], confirmedMonthlyBills: {}, skippedMonthlyBills: {}
  };
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function read(raw) {
  if (raw === null) return defaults();
  const data = JSON.parse(raw);
  if (!record(data) || (data.version != null && data.version !== 1)) throw new Error('扩展记录版本或格式无效');
  const result = { ...defaults(), ...data };
  for (const field of ['subtasks', 'recurrence', 'monthlyAnchors', 'successors', 'confirmedMonthlyBills', 'skippedMonthlyBills']) {
    if (!record(result[field])) throw new Error('扩展记录格式无效');
  }
  if (!Array.isArray(result.hiddenBlocks) || !Array.isArray(result.reportArchive) ||
      !result.reportArchive.every(record) || Object.values(result.subtasks).some(list =>
        !Array.isArray(list) || !list.every(item => record(item) && typeof item.text === 'string')) ||
      !Object.values(result.confirmedMonthlyBills).every(Array.isArray) ||
      !Object.values(result.skippedMonthlyBills).every(Array.isArray)) throw new Error('扩展记录格式无效');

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
      current = read(raw);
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
