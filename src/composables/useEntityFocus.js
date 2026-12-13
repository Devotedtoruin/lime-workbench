import { nextTick, onMounted, ref, watch } from 'vue';

// Normal lists put listRef on their containing element. Virtual lists expose
// scrollToIndex instead and need the index in the *filtered, sorted* rows.
export function useEntityFocus(wb, kind, { records, reveal, rows }) {
  const listRef = ref(null);
  const highlightedId = ref(null);

  // Consuming a request clears focusEntity too. Only a *new* navigation
  // should retire the highlight and any extra row shown for the previous hit.
  watch(() => wb.navigationRevision?.value, () => { highlightedId.value = null; }, { flush: 'sync' });

  onMounted(() => {
    watch(() => wb.focusEntity?.value, async (target, _, onCleanup) => {
      if (target?.kind !== kind || target.id == null) return;
      let active = true;
      onCleanup(() => { active = false; });
      const current = () => active && wb.focusEntity.value === target;
      try {
        const record = records().find(item => item.id === target.id);
        if (!record) return;
        reveal?.(record);
        highlightedId.value = record.id;
        // A filter change can replace the entire VirtualList. Wait for its new
        // ref and for the command dialog to restore focus before moving it.
        await nextTick();
        if (!current() || !listRef.value) return;
        // TransitionGroup can retain the old highlighted element while it exits.
        const matches = row => row?.dataset.entityId === String(record.id);
        const row = rows
          ? await listRef.value.scrollToIndex(rows.value.findIndex(item => item.id === record.id))
          : [...listRef.value.querySelectorAll('.is-highlighted')].find(matches);
        if (!current() || !matches(row) || row.closest?.('[inert]')) return;
        const tall = row.getBoundingClientRect?.().height > window.innerHeight * 0.75;
        row.scrollIntoView({ block: tall ? 'start' : 'center', inline: 'nearest', behavior: 'instant' });
        row.focus({ preventScroll: true });
      } finally {
        if (current()) wb.consumeFocusEntity?.(target);
      }
    }, { immediate: true });
  });

  return { listRef, highlightedId };
}
