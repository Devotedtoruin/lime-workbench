import { onScopeDispose, ref, shallowRef, watch } from 'vue';
import { clearAgentSession, loadAgentConfig, onAgentSessionReset, sameAgentService } from '../../js/agent.js';

// Each signal owns exactly one request. Abort alone cannot protect a resolved promise or its finally.
export function useAIRequest(...sources) {
  const busy = ref(false);
  const revision = ref(0);
  const config = shallowRef(loadAgentConfig());
  let active;

  function cancel() {
    active?.abort();
    active = null;
    busy.value = false;
    revision.value++;
  }
  const unsubscribe = onAgentSessionReset(() => {
    cancel();
    config.value = loadAgentConfig();
  });
  if (sources.length) watch(sources, cancel, { flush: 'sync' });
  onScopeDispose(() => { unsubscribe(); cancel(); });

  // A different tab can change localStorage before the storage event is delivered.
  function sync() {
    if (sameAgentService(config.value, loadAgentConfig())) return true;
    clearAgentSession();
    return false;
  }
  function start() {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    busy.value = true;
    sync();
    return controller.signal;
  }
  function current(signal) {
    return active?.signal === signal && sync();
  }
  function finish(signal) {
    if (active?.signal !== signal) return;
    active = null;
    busy.value = false;
  }
  return { busy, config, revision, start, current, finish, cancel, sync };
}
