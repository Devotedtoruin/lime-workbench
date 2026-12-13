import { nextTick, ref, watch } from 'vue';

// Handle shortcuts both on entry and while already on the destination page.
// Wait for the command dialog to release focus before revealing the field.
export function useEntityPrefill(wb, slot, apply) {
  const field = ref(null);
  watch(() => wb.prefillState?.[slot], async payload => {
    if (!payload || wb.prefillState.kind !== slot) return;
    const revision = wb.navigationRevision?.value;
    apply(wb.consumePrefill(slot));
    await nextTick();
    const input = field.value;
    if (revision !== wb.navigationRevision?.value || !input || input.closest?.('[inert]')) return;
    input.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    input.focus({ preventScroll: true });
  }, { immediate: true });
  return field;
}

// Holding Enter to accept a shortcut must not immediately submit the new form.
export function preventRepeatedSubmit(event) {
  if (event.repeat) event.preventDefault();
}
