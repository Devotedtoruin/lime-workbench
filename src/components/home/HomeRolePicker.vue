<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useWorkbench } from '../../composables/useWorkbench.js';
import { asset } from '../../lib/assets.js';

const emit = defineEmits(['close']);
const wb = useWorkbench();
const picker = ref(null);
const pendingRoleId = ref(wb.currentRole.value.id);
const seedRoleLinks = ref(false);
const roles = wb.ROLE_IDS.map(id => wb.ROLE_PROFILES[id]);
const selected = computed(() => wb.ROLE_PROFILES[pendingRoleId.value]);

watch(wb.currentRole, role => { pendingRoleId.value = role.id; });
function focusSelection() {
  picker.value.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  picker.value.scrollIntoView({ block: 'nearest', behavior: 'instant' });
}
onMounted(focusSelection);
defineExpose({ focusSelection });

function confirmRoleSelection() {
  if (wb.applyRoleFrame(pendingRoleId.value, { seedLinks: seedRoleLinks.value })) emit('close');
}
</script>

<template>
  <section
    id="home-role-picker" ref="picker" class="role-switcher" aria-labelledby="role-picker-title"
    @keydown.esc.stop="emit('close')"
  >
    <h2 id="role-picker-title">选择工作身份</h2>
    <div class="role-tabs" role="group" aria-label="职业身份列表">
      <button
        v-for="role in roles" :key="role.id" class="role-tab" type="button"
        :aria-pressed="role.id === pendingRoleId" @click="pendingRoleId = role.id"
      >
        <img :src="asset(`assets/icons/${role.icon}.svg`)" alt="" />
        <span><strong>{{ role.name }}</strong><small>{{ role.badge }}</small></span>
      </button>
    </div>
    <p aria-live="polite">{{ selected.tagline }}</p>
    <div class="role-switcher-foot">
      <label class="role-seed-check">
        <input v-model="seedRoleLinks" type="checkbox" class="checkbox" />
        同时导入精选网站（跳过已有链接）
      </label>
      <div class="role-switcher-actions">
        <button type="button" class="btn btn-ghost btn-sm" @click="emit('close')">取消</button>
        <button type="button" class="btn btn-primary btn-sm" @click="confirmRoleSelection">
          应用「{{ selected.name }}」视图
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.role-switcher {
  display: grid; gap: var(--s2); padding: var(--s4);
  border-radius: var(--radius-control); border: 1px solid var(--line);
  background: var(--surface); scroll-margin: 84px 0 calc(90px + env(safe-area-inset-bottom));
}
h2 { font-size: var(--text-body); }
.role-tabs { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: var(--s2); }
.role-tab {
  display: flex; align-items: center; text-align: left; gap: var(--s2);
  padding: var(--s2) var(--s3); min-height: 44px; border: 1px solid var(--line);
  background: var(--surface); color: var(--ink-soft); border-radius: var(--radius-control);
}
.role-tab img { width: 16px; flex: none; }
.role-tab strong { display: block; font-size: var(--text-body); }
.role-tab small, p { font-size: var(--text-meta); color: var(--muted); }
.role-tab:hover, .role-tab[aria-pressed="true"] {
  color: var(--brand-deep); border-color: var(--brand); background: var(--brand-pale);
}
.role-tab[aria-pressed="true"] { box-shadow: inset 0 0 0 1px var(--brand); }
.role-switcher-foot, .role-seed-check, .role-switcher-actions { display: flex; align-items: center; gap: var(--s2); }
.role-switcher-foot { flex-wrap: wrap; border-top: 1px solid var(--line); padding-top: var(--s2); }
.role-seed-check { font-size: var(--text-sm); cursor: pointer; min-height: 36px; }
.role-seed-check input { flex: none; margin: 0; }
.role-switcher-actions { margin-left: auto; flex-wrap: wrap; justify-content: flex-end; }
@container workbench (max-width: 800px) {
  .role-tabs { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container workbench (max-width: 520px) {
  .role-switcher { padding: var(--s3); }
  .role-tabs { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .role-tab { justify-content: center; padding: var(--s1); gap: var(--s1); }
  .role-tab small { display: none; }
  .role-tab strong, .role-seed-check { font-size: var(--text-meta); }
  .role-switcher-actions .btn { padding: 0 var(--s2); min-height: 40px; }
}
@container workbench (max-width: 340px) {
  .role-tab img { display: none; }
}
</style>
