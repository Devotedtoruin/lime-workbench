<script setup>
import { computed, nextTick, ref } from 'vue';
import { asset } from '../../lib/assets.js';
import { useWorkbench } from '../../composables/useWorkbench.js';
import LedgerCharts from '../LedgerCharts.vue';
import PriorityMatrix from '../PriorityMatrix.vue';
import HomeAgenda from './HomeAgenda.vue';
import HomeReminders from './HomeReminders.vue';
import HomeRoleHub from './HomeRoleHub.vue';
import HomeSummary from './HomeSummary.vue';
import HomeWorkspace from './HomeWorkspace.vue';

const emit = defineEmits(['new-task', 'choose-role']);
const wb = useWorkbench();
const customizingBlocks = ref(false);
const customizer = ref(null);
const widths = [4, 6, 8, 12];
const matrixOpened = ref(false);
const noteDraft = ref(null);
const linkDraft = ref(null);
const chartsOpened = ref(false);
const showMatrix = computed(() => matrixOpened.value || wb.state.todos.some(t => !t.done));
const showCharts = computed(() => chartsOpened.value || wb.state.ledger.length > 0);

async function customize() {
  customizingBlocks.value = true;
  await nextTick();
  customizer.value.focus({ preventScroll: true });
  customizer.value.scrollIntoView({ block: 'start', behavior: 'instant' });
}
</script>

<template>
  <div v-if="customizingBlocks" ref="customizer" tabindex="-1" class="blocks-customizer panel glass rim">
    <div class="blocks-toolbar">
      <h2 class="panel-title">定制看板布局</h2>
      <div class="blocks-actions">
        <button class="btn btn-ghost btn-sm" type="button" @click="wb.resetBlocksLayout()">
          <img :src="asset('assets/icons/rotate-ccw.svg')" alt="" />恢复默认布局
        </button>
        <button class="btn btn-primary btn-sm" type="button" @click="customizingBlocks = false">
          <img :src="asset('assets/icons/check.svg')" alt="" />完成布局定制
        </button>
      </div>
    </div>
    <p>选择要显示的卡片。在卡片上方调整顺序和桌面宽度，修改自动保存。</p>
    <div class="customizer-chips" role="group" aria-label="显示模块">
      <button
        v-for="b in wb.blocks.value" :key="b.id" type="button" class="chip"
        :class="{ 'is-active': wb.isBlockVisible(b.id) }" :aria-pressed="wb.isBlockVisible(b.id)"
        @click="wb.toggleBlockVisible(b.id)"
      >
        {{ b.title }}<small>{{ wb.isBlockVisible(b.id) ? '显示中' : '已隐藏' }}</small>
      </button>
    </div>
  </div>

  <section v-if="wb.visibleBlocks.value.length" class="blocks" aria-label="我的看板">
    <div
      v-for="(block, bi) in wb.visibleBlocks.value" :key="block.id" class="block"
      :class="[`span-${block.span}`, `block-${block.id}`]" :style="{ '--span': block.span }"
    >
      <div v-if="customizingBlocks" class="block-tools">
        <strong>{{ block.title }}</strong>
        <div class="span-pills" role="group" :aria-label="`${block.title}桌面宽度`">
          <button
            v-for="width in widths" :key="width" type="button" class="span-pill"
            :class="{ 'is-active': block.span === width }" :aria-pressed="block.span === width"
            @click="wb.setBlockSpan(block.id, width)"
          >{{ width }}/12</button>
        </div>
        <div class="block-buttons">
          <button class="btn-icon btn-xs" type="button" title="前移" :disabled="bi === 0" @click="wb.moveBlock(block.id, -1)">
            <img :src="asset('assets/icons/chevron-left.svg')" alt="前移" />
          </button>
          <button class="btn-icon btn-xs" type="button" title="后移" :disabled="bi === wb.visibleBlocks.value.length - 1" @click="wb.moveBlock(block.id, 1)">
            <img :src="asset('assets/icons/chevron-right.svg')" alt="后移" />
          </button>
          <button class="btn-icon btn-xs is-danger" type="button" title="隐藏此模块" @click="wb.toggleBlockVisible(block.id)">
            <img :src="asset('assets/icons/x.svg')" alt="隐藏" />
          </button>
        </div>
      </div>

      <HomeAgenda v-if="block.id === 'tasks'" @new-task="emit('new-task', $event)" />
      <HomeReminders v-else-if="block.id === 'reminders'" />
      <HomeRoleHub v-else-if="block.id === 'role-hub'" @choose-role="emit('choose-role')" />
      <HomeWorkspace v-else-if="block.id === 'notes'" v-model:draft="noteDraft" kind="note" />
      <HomeWorkspace v-else-if="block.id === 'links'" v-model:draft="linkDraft" kind="link" />

      <section v-else-if="block.id === 'matrix'" class="panel glass rim card matrix-panel" @input="matrixOpened = true">
        <div class="panel-head">
          <h2 class="panel-title"><img :src="asset('assets/icons/layout-dashboard.svg')" alt="" />四象限优先级矩阵</h2>
          <button class="btn btn-text" type="button" @click="emit('new-task')">新建任务</button>
        </div>
        <PriorityMatrix v-if="showMatrix" @edit-task="emit('new-task', $event)" />
        <div v-else class="card-hint">
          <p>还没有待办，可按轻重缓急安排任务。</p>
          <button class="btn btn-soft btn-sm" type="button" @click="matrixOpened = true">展开矩阵</button>
        </div>
      </section>
      <section v-else-if="block.id === 'charts'" class="panel glass rim card charts-panel">
        <div class="panel-head">
          <h2 class="panel-title"><img :src="asset('assets/icons/activity.svg')" alt="" />收支趋势与分类</h2>
          <button class="btn btn-text" type="button" @click="wb.goto('ledger')">查看账本</button>
        </div>
        <LedgerCharts v-if="showCharts" compact />
        <div v-else class="card-hint">
          <p>记下第一笔收支后，图表会自动更新。</p>
          <button class="btn btn-soft btn-sm" type="button" @click="chartsOpened = true">图表与预算</button>
        </div>
      </section>
      <HomeSummary v-else :kind="block.id" />
    </div>
  </section>
  <HomeSummary v-if="wb.visibleBlocks.value.length" kind="today" />
  <div v-if="!customizingBlocks" class="blocks-toolbar">
    <p v-if="!wb.visibleBlocks.value.length">所有卡片已隐藏，可在布局中重新显示。</p>
    <button class="btn btn-ghost btn-sm" type="button" @click="customize">
      <img :src="asset('assets/icons/sliders-horizontal.svg')" alt="" />定制看板布局
    </button>
  </div>
</template>

<style scoped>
.blocks { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: var(--home-gap); align-items: start; }
.block { grid-column: span var(--span); min-width: 0; container: home-card / inline-size; }
.block :deep(.card) { min-width: 0; padding: var(--s4) var(--s5) var(--s5); }
.block :deep(.panel-head) { flex-wrap: wrap; gap: var(--s2); margin-bottom: var(--s3); min-height: 32px; }
.block :deep(.panel-title) { gap: var(--s2); }
.block :deep(.btn-text) { font-size: var(--text-sm); min-height: 32px; white-space: nowrap; }
.matrix-panel :deep(.quadrant-cell) { min-height: 0; padding: var(--s3); gap: var(--s2); }
.matrix-panel :deep(.q-empty) { padding: var(--s2); }
.matrix-panel :deep(.q-card-meta) { overflow-wrap: anywhere; }
.card-hint, .blocks-toolbar, .blocks-actions, .customizer-chips, .block-tools, .block-buttons, .span-pills {
  display: flex; align-items: center; flex-wrap: wrap; gap: var(--s2);
}
.card-hint, .blocks-customizer p, .blocks-toolbar p { color: var(--muted); font-size: var(--text-sm); }
.card-hint { justify-content: space-between; }
.blocks-toolbar { justify-content: flex-end; }
.blocks-customizer { scroll-margin-top: 84px; }
.blocks-customizer .blocks-toolbar { justify-content: space-between; }
.blocks-customizer p { margin: var(--s3) 0; }
.chip {
  display: inline-flex; gap: var(--s2); align-items: center; min-height: 38px; padding: 0 var(--s3);
  background: var(--surface); color: var(--ink-soft); border: 1px solid var(--line); border-radius: var(--radius-control);
}
.chip:hover, .chip.is-active { border-color: var(--brand); color: var(--brand-deep); }
.chip.is-active { background: var(--brand-pale); }
.chip small { font-size: var(--text-2xs); }
.block-tools {
  margin-bottom: var(--s2); padding: var(--s2) var(--s3); border-radius: var(--radius-control);
  border: 1px dashed color-mix(in srgb, var(--brand) 60%, var(--line)); background: var(--surface);
  font-size: var(--text-meta);
}
.block-tools strong { margin-right: auto; }
.block-buttons, .span-pills { gap: 2px; }
.span-pill { background: none; border: none; color: var(--muted); padding: 6px; border-radius: 6px; min-height: 32px; }
.span-pill:hover, .span-pill.is-active { color: var(--brand-deep); background: var(--brand-pale); }
.span-pill.is-active { box-shadow: inset 0 0 0 1px var(--brand); }
@container home-card (max-width: 420px) {
  .block :deep(.card) { padding: var(--s3) var(--s4) var(--s4); }
  .block :deep(.panel-head) { margin-bottom: var(--s2); }
  .block :deep(.panel-title) { gap: 6px; }
  .block-tools .span-pills { order: 1; flex-basis: 100%; }
  .block-tools .span-pill { flex: 1; }
  .block-buttons .btn-icon { height: 36px; width: 36px; flex-basis: 36px; }
  .matrix-panel :deep(.q-card) { grid-template-columns: 24px minmax(0, 1fr); }
  .matrix-panel :deep(.q-move-pills) { grid-column: 2; flex-wrap: wrap; }
  .matrix-panel :deep(.q-quick-input) { min-width: 0; }
  .charts-panel :deep(.budget-edit-form), .charts-panel :deep(.budget-actions), .charts-panel :deep(.chart-head-top) { flex-wrap: wrap; }
  .charts-panel :deep(.chart-box) { padding: var(--s3); }
  .charts-panel :deep(.pie-legend li) { min-width: 0; }
}
@container home-card (max-width: 340px) {
  .block :deep(.card) { padding-inline: var(--s3); }
  .block :deep(.panel-title) { font-size: var(--text-body); }
}
@container workbench (max-width: 790px) {
  .blocks { grid-template-columns: minmax(0, 1fr); }
  .block { grid-column: 1; }
}
</style>
