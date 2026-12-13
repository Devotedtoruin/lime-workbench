import { resolveRoleBlocks } from './roles.js';

const BLOCKS = [
  { id: 'tasks', title: '今日任务清单', core: true },
  { id: 'reminders', title: '近期提醒', widget: 'reminders' },
  { id: 'role-hub', title: '职业工作台', core: true },
  { id: 'matrix', title: '四象限优先级', widget: 'tasks' },
  { id: 'notes', title: '工作笔记', widget: 'notes' },
  { id: 'links', title: '常用链接', widget: 'links' },
  { id: 'rhythm', title: '近 7 天趋势', widget: 'rhythm' },
  { id: 'review', title: '今日复盘', widget: 'work' },
  { id: 'charts', title: '月度收支与分类', widget: 'ledger' },
  { id: 'ledger', title: '本月收支与预算', widget: 'ledger' }
];

export const DEFAULT_BLOCKS = resolveRoleBlocks('general', BLOCKS).blocks;

export const layoutItems = blocks => blocks.map(({ id, span }) => ({ id, span }));

export function readDashboard(saved, roleId) {
  // Existing arrays are user layouts. Equality with another role's defaults is
  // not evidence that the user opted into automatic reordering.
  const items = Array.isArray(saved) ? saved : saved?.blocks;
  if (Array.isArray(items)) return { blocks: sanitizeBlocksLayout(items), customized: saved.customized !== false };
  return { blocks: resolveRoleBlocks(roleId, DEFAULT_BLOCKS).blocks, customized: false };
}

// Preserve legacy order before appending newly introduced modules. Never insert a
// card in front of the user's first item (including layouts predating role-hub).
export function sanitizeBlocksLayout(raw) {
  const byId = new Map(DEFAULT_BLOCKS.map(block => [block.id, { ...block }]));
  const ordered = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const base = byId.get(item?.id);
    if (!base) continue;
    if ([4, 6, 8, 12].includes(Number(item.span))) base.span = Number(item.span);
    ordered.push(base);
    byId.delete(item.id);
  }
  return [...ordered, ...byId.values()];
}

export function followsRoleLayout(blocks, { roleId, hiddenBlocks }, widgets) {
  const defaults = resolveRoleBlocks(roleId, DEFAULT_BLOCKS);
  return blocks.length === defaults.blocks.length && blocks.every(({ id, span }, i) =>
    defaults.blocks[i].id === id && defaults.blocks[i].span === span) &&
    hiddenBlocks.length === defaults.hiddenBlocks.length && defaults.hiddenBlocks.every(id => hiddenBlocks.includes(id)) &&
    !Object.values(widgets).includes(false);
}
