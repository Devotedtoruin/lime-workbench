<script setup>
import { computed } from 'vue';
import { useWorkbench } from '../../composables/useWorkbench.js';

const props = defineProps({ link: { type: Object, required: true }, compact: Boolean });
const wb = useWorkbench();
const category = computed(() => wb.getLinkMeta(props.link.url, props.link.id).category);
const host = computed(() => {
  try { return new URL(props.link.url).hostname.replace(/^www\./, ''); }
  catch { return props.link.url; }
});
const initial = computed(() => ([...String(props.link.title || host.value).trim()][0] || 'L').toUpperCase());
</script>

<template>
  <a
    class="home-site" :class="{ compact }" :href="link.url" target="_blank" rel="noopener noreferrer"
    :title="`${link.title} · ${category} · ${link.url}`" @click="wb.recordLinkVisit(link.url, link.id)"
  >
    <span class="initial" aria-hidden="true">{{ initial }}</span>
    <span class="link-copy">
      <strong>{{ link.title }}</strong>
      <small v-if="!compact">{{ category }} · {{ host }}</small>
    </span>
  </a>
</template>

<style scoped>
.home-site {
  display: flex; align-items: center; gap: var(--s2); min-width: 0;
  text-decoration: none; color: var(--ink); font-size: var(--text-sm); padding: var(--s1);
  border-radius: 8px;
}
.home-site:hover { color: var(--brand-deep); background: var(--brand-pale); }
.initial {
  width: 32px; height: 32px; flex: none; display: grid; place-items: center;
  background: var(--brand-pale); color: var(--brand-deep); border-radius: 8px; font-weight: 750;
}
.compact .initial { width: 26px; height: 26px; font-size: var(--text-meta); }
.link-copy { min-width: 0; }
.link-copy > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.link-copy small { font-size: var(--text-2xs); color: var(--muted); }
</style>
