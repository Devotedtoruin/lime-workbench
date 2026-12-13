// offsets[i] 是第 i 行顶部；末项是总高度，最后一行不再加间距。
export function rowOffsets(keys, sizes, estimate, gap) {
  const offsets = [0];
  for (let i = 0; i < keys.length; i++) {
    const height = sizes.get(keys[i]) ?? estimate;
    offsets.push(offsets[i] + height + (i + 1 < keys.length ? gap : 0));
  }
  return offsets;
}

function rowAt(offsets, top) {
  let low = 0;
  let high = offsets.length - 1;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (offsets[mid] <= top) low = mid;
    else high = mid;
  }
  return low;
}

export function visibleRange(offsets, scrollTop, viewport, buffer) {
  const count = offsets.length - 1;
  const top = Math.max(0, Math.min(scrollTop, offsets[count] - viewport));
  const start = Math.max(0, rowAt(offsets, top) - buffer);
  const end = Math.min(count, rowAt(offsets, top + viewport) + 1 + buffer);
  return { start, end };
}

// 替换估高时保持首个可见行的位置；已滚到底部时让末行仍然可见。
export function anchoredScrollTop(before, after, top, viewport) {
  const limit = Math.max(0, after.at(-1) - viewport);
  if (top <= 0) return 0;
  if (top + viewport >= before.at(-1) - 1) return limit;
  const index = rowAt(before, top);
  return Math.max(0, Math.min(limit, after[index] + top - before[index], after[index + 1]));
}
