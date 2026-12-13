# 青柠工作台 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用可直接操作的默认首页替代堆叠式引导，修复复现的数据与导航错误。

**Architecture:** 保留 Vue 单例的公共调用接口、存储校验与回滚机制。把跨入口决策和看板规则提取为共享逻辑；复杂界面按任务拆组件，用现有样式变量和布局断点。

**Tech Stack:** Vue 3、Vite 8、Node.js Test Runner、Edge CDP。

**Spec:** [设计与验收](../specs/2026-12-13-workbench-design.md)

## Global Constraints

Node.js 22.12+。保留 14 页、5 种职业、主题、快捷键、离线能力、备份和自定义看板。既有数据不清空、不推断旧账来源。不增加远程依赖、不手改构建产物、不推送、不发布。

## Review Focus

1. 只读或容量耗尽：切换笔记不能丢稿。
2. 失败重试：不能再次写入已成功的支出。
3. 删除后撤销：项目与收入同步恢复。
4. 筛选与长列表：命中未渲染的记录也能定位。
5. 旧布局用户：重载不重置模块顺序和隐藏偏好。

## Tasks

### 1. 持久化与日统计

- [x] 在 `tests/workbench.test.mjs` 和 `tests/review.test.mjs` 中复现：两条同额模板、项目回款删除撤销、两轮专注稍后处理、跨日完成；运行 `node --test tests/workbench.test.mjs tests/review.test.mjs` 确认失败。
- [x] 修改 `src/composables/useWorkbench.js`、`js/state.js`、`js/alerts.js`、`js/review.js`。保留 `deleteLedgerRecord(id)`、`reviewFor(day,state)` 等原接口，给新流水添加可选来源标识，校验旧记录仍可读。确保重载后来源保留、回滚无残留。
- [x] 重跑上述用例并跑 `node --test tests/state.test.mjs tests/alerts.test.mjs`，预期全部通过。

### 2. 编辑和命令

- [x] 在 `tests/ai-lifecycle.test.mjs` 及笔记组件回归中，用真实 setup 复现 `午饭28元；喝水6000ml` 重试、同一笔记重新定位、无匹配搜索及写入失败。
- [x] 调整 `src/views/NotesView.vue` 的切换判定与移动焦点，`src/views/BookmarksView.vue` 和存储层按书签实体隔离元数据。让 `src/components/CommandPalette.vue` 及 `src/views/HomeView.vue` 使用同一命令解析优先级和失败项队列。
- [x] 组件回归验证：同一笔支出仅执行一次，失败项可修正，`打开待办` 是导航，失败草稿仍可复制，笔记正文未被旧值替换。

### 3. 导航与定位

- [x] 向 `tests/search.test.mjs` 添加实体 ID 断言，`tests/workbench.test.mjs` 验证后退关闭抽屉且重复点击不入历史。
- [x] 在 `js/search.js` 为结果保留 `entityId`，通过现有 `openEntity(item)`、`focusEntity` 接入 `TodoView`、`LedgerView`、`BookmarksView`、`CalendarView`、`SportView`。检查滚动、虚拟列表与筛选，保持普通导航不受上次搜索影响。
- [x] 在浏览器里定位非今日任务和非当月流水；验证刷新及后退不会重新选中旧目标。

### 4. 首页与响应式布局

- [x] 更新 `tests/roles.test.mjs` 和 `tools/workbench-smoke.mjs`，断言默认顺序、旧布局保持、首屏清单、角色按需打开。
- [x] 在 `js/roles.js` 和看板逻辑设新默认；将 `HomeView.vue` 里的独立大块抽为组件。精简 `TopBar.vue`、`SideRail.vue`，用 `src/styles/base.css`、各页局部样式处理窄屏，调整 `ToolboxView.vue`、`SettingsView.vue` 和账本操作顺序。
- [x] 确认 320、390、1024、1440 像素宽无横向页面滚动，默认任务首屏可达，切换主题、职业和自定义布局可用。

### 5. 整体验收

- [x] `npm test`、`npm run build:static`、`node tools/gen-theme-meta.mjs --check`、`node tools/workbench-smoke.mjs` 均以退出码 0 结束，复查视觉、离线页面和最终差异。仅交付本地变更。
