<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, shallowRef, triggerRef, watch } from 'vue';
import { anchoredScrollTop, rowOffsets, visibleRange } from '../../js/virtual-list.js';

const props = defineProps({
  items: { type: Array, required: true },
  keyField: { type: String, default: 'id' },
  itemHeight: { type: Number, default: 68 },
  buffer: { type: Number, default: 6 },
  threshold: { type: Number, default: 80 },
  maxHeight: { type: [String, Number], default: '620px' },
  tag: { type: String, default: 'div' },
  listClass: { type: String, default: '' },
  rowClass: { type: Function, default: null },
  animName: { type: String, default: 'list-anim' }
});

const containerRef = ref(null);
const listRef = ref(null);
const scrollTop = ref(0);
const viewportHeight = ref(600);
const heights = shallowRef(new Map());
const gap = 8;
let measuredWidth = 0;
let observer;
let navigation = 0;

const isVirtual = computed(() => props.items.length > props.threshold);
const cssMaxHeight = computed(() => typeof props.maxHeight === 'number' ? `${props.maxHeight}px` : props.maxHeight);
const keys = computed(() => props.items.map((item, index) => item?.[props.keyField] ?? index));
const offsets = computed(() => rowOffsets(keys.value, heights.value, props.itemHeight, gap));
const range = computed(previous => {
  const next = visibleRange(offsets.value, scrollTop.value, viewportHeight.value, props.buffer);
  return previous?.start === next.start && previous.end === next.end ? previous : next;
});

const visibleItems = computed(() => {
  const { start, end } = range.value;
  return props.items.slice(start, end).map((item, idx) => ({
    item,
    index: start + idx,
    key: keys.value[start + idx]
  }));
});

const spacerStyle = computed(() => {
  const { start, end } = range.value;
  const positions = offsets.value;
  return {
    paddingTop: `${positions[start]}px`,
    paddingBottom: `${positions.at(-1) - positions[end] + (end < props.items.length ? gap : 0)}px`
  };
});

// 插槽的根元素就是行本身，不在 ul 与 li 之间插入测量节点。
function measure() {
  const container = containerRef.value;
  if (!container?.clientHeight) return;
  const before = offsets.value;
  const { start } = range.value;
  const rows = listRef.value.children;
  let changed = measuredWidth !== container.clientWidth;
  if (changed) {
    heights.value.clear();
    measuredWidth = container.clientWidth;
  }
  for (let i = 0; i < rows.length; i++) {
    const key = keys.value[start + i];
    const height = rows[i].getBoundingClientRect().height;
    if (height > 0 && heights.value.get(key) !== height) {
      heights.value.set(key, height);
      changed = true;
    }
  }
  viewportHeight.value = container.clientHeight;
  if (!changed) return;
  triggerRef(heights);
  scrollTop.value = anchoredScrollTop(before, offsets.value, scrollTop.value, viewportHeight.value);
}

// 在同一次 Vue 更新完成时同步锚点，避免远距离跳转时读回测量前的 scrollTop。
watch(scrollTop, top => {
  const container = containerRef.value;
  if (container && container.scrollTop !== top) container.scrollTop = top;
}, { flush: 'post' });
watch(keys, current => {
  const retained = new Set(current);
  for (const key of heights.value.keys()) {
    if (!retained.has(key)) heights.value.delete(key);
  }
});
watch(isVirtual, () => { scrollTop.value = 0; });

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') observer = new ResizeObserver(measure);
  watch(containerRef, container => {
    observer?.disconnect();
    if (container) {
      observer?.observe(container);
      observer?.observe(listRef.value);
      measure();
    }
  }, { immediate: true, flush: 'post' });
});
onUpdated(measure);
onBeforeUnmount(() => observer?.disconnect());

async function scrollToIndex(index) {
  const request = ++navigation;
  await nextTick();
  if (request !== navigation || !Number.isInteger(index) || index < 0 || index >= props.items.length) return;
  const container = containerRef.value;
  if (container && (index < range.value.start || index >= range.value.end)) {
    // 先定位到估算窗口，等 Vue 渲染并测量后再对齐真实行。
    container.scrollTop = offsets.value[index];
    scrollTop.value = container.scrollTop;
    await nextTick();
  }
  if (request !== navigation || !listRef.value) return;
  const row = container
    ? listRef.value.children[index - range.value.start]
    : [...listRef.value.$el.children].filter(el => !el.classList.contains(`${props.animName}-leave-active`))[index];
  if (!row) return;
  const tall = row.getBoundingClientRect().height > (container?.clientHeight || window.innerHeight);
  row.scrollIntoView({ block: tall ? 'start' : 'nearest', inline: 'nearest', behavior: 'instant' });
  if (container) scrollTop.value = container.scrollTop;
  return row;
}

defineExpose({ scrollToIndex });
</script>

<template>
  <div
    v-if="isVirtual"
    ref="containerRef"
    class="virtual-scroll-viewport"
    :style="{ maxHeight: cssMaxHeight }"
    @scroll.passive="scrollTop = $event.target.scrollTop"
  >
    <div class="virtual-scroll-spacer" :style="spacerStyle">
      <component :is="tag" ref="listRef" class="virtual-scroll-content" :class="listClass" :style="{ gap: `${gap}px` }">
        <slot
          v-for="entry in visibleItems"
          :key="entry.key"
          :item="entry.item"
          :index="entry.index"
          :row-class="rowClass?.(entry.item, entry.index)"
        />
      </component>
    </div>
  </div>

  <TransitionGroup v-else ref="listRef" :tag="tag" :name="animName" class="virtual-flat-list" :class="listClass" :style="{ gap: `${gap}px` }">
    <slot
      v-for="(item, index) in items"
      :key="keys[index]"
      :item="item"
      :index="index"
      :row-class="rowClass?.(item, index)"
    />
  </TransitionGroup>
</template>

<style scoped>
.virtual-scroll-viewport {
  overflow-y: auto;
  overflow-x: hidden;
  overflow-anchor: none;
  position: relative;
  -webkit-overflow-scrolling: touch;
  contain: content;
}
.virtual-scroll-content,
.virtual-flat-list {
  display: flex;
  flex-direction: column;
  position: relative;
}
</style>
