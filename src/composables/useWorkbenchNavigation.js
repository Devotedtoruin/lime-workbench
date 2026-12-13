import { ref } from 'vue';
import { ALL_NAV_PAGES } from '../../js/roles.js';

const validPage = page => ALL_NAV_PAGES.includes(page) ? page : 'home';
const pageFromUrl = () => new URLSearchParams(location.search).get('page');
const blankEntity = () => ({ kind: '', id: null, ts: 0 });
const blankTool = () => ({ group: '', tool: '', ts: 0 });

export function useWorkbenchNavigation() {
  const currentPage = ref(validPage(pageFromUrl()));
  const mobileDrawerOpen = ref(false);
  const todoFilter = ref('today');
  const toolboxTarget = ref(blankTool());
  const focusEntity = ref(blankEntity());
  const navigationRevision = ref(0);
  const guards = new Set();
  let transition = null;
  let revision = 0;
  const initial = globalThis.history?.state;
  let position = Number.isSafeInteger(initial?.limeIndex) ? initial.limeIndex : 0;
  let restoring = false;
  if (initial?.limeIndex !== position) {
    globalThis.history?.replaceState?.({ ...initial, page: currentPage.value, limeIndex: position }, '', location.href);
  }

  function registerPageGuard(guard) {
    guards.add(guard);
    return () => guards.delete(guard);
  }

  function consumeFocusEntity(target) {
    if (focusEntity.value === target) focusEntity.value = blankEntity();
  }

  function pushPage(page) {
    const url = new URL(location.href);
    url.searchParams.set('page', page);
    history.pushState({ page, limeIndex: position + 1 }, '', url);
    position++;
  }

  function navigate(page, { filter, entity, tool, pop = false, index, prefill } = {}) {
    const target = validPage(page);
    const changing = target !== currentPage.value;
    // A newer click or Back supersedes the pending callback, even when skipping the
    // animation still causes the browser to run that callback asynchronously.
    const request = ++revision;
    transition?.skipTransition?.();
    transition = null;
    mobileDrawerOpen.value = false;
    if (changing && [...guards].some(guard => guard() === false)) {
      if (pop) {
        if (Number.isSafeInteger(index) && position !== index && history.go) {
          // Pushing here truncates the forward stack and creates a duplicate on Back.
          restoring = true;
          history.go(position - index);
        } else pushPage(currentPage.value); // Entry from a previous, unindexed version.
      }
      return false;
    }

    function commit() {
      if (request !== revision) return;
      if (changing && !pop) pushPage(target);
      if (pop && Number.isSafeInteger(index)) position = index;
      if (filter) todoFilter.value = filter;
      navigationRevision.value++;
      focusEntity.value = entity || blankEntity();
      toolboxTarget.value = tool || blankTool();
      prefill?.();
      currentPage.value = target;
      if (!pop && (changing || (!entity && !tool))) window.scrollTo({ top: 0, behavior: 'instant' });
    }

    const direction = ALL_NAV_PAGES.indexOf(target) - ALL_NAV_PAGES.indexOf(currentPage.value);
    document.documentElement.dataset.navDir = direction > 0 ? 'down' : direction < 0 ? 'up' : '';
    // A draft must not change between its final save and the route commit.
    if (guards.size || pop || !changing || typeof document.startViewTransition !== 'function' ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      commit();
    } else {
      transition = document.startViewTransition(commit);
      const finish = () => { if (revision === request) transition = null; };
      transition.finished.then(finish, finish);
    }
    return true;
  }

  window.addEventListener('popstate', event => {
    const index = event.state?.limeIndex;
    const restored = restoring && index === position;
    restoring = false;
    if (!restored) navigate(event.state?.page || pageFromUrl(), { pop: true, index });
  });

  function goto(page, filter = null, prefill) {
    return navigate(page, { filter, prefill });
  }
  function openToolbox(group = '', tool = '') {
    return navigate('toolbox', { tool: { group: String(group), tool: String(tool), ts: Date.now() } });
  }
  function openEntity(item) {
    if (!item?.page) return false;
    if (item.entityId == null) return goto(item.page);
    return navigate(item.page, { entity: { kind: String(item.kind || ''), id: item.entityId, ts: Date.now() } });
  }

  return { currentPage, mobileDrawerOpen, todoFilter, toolboxTarget, focusEntity, navigationRevision,
    goto, openToolbox, openEntity, registerPageGuard, consumeFocusEntity };
}
