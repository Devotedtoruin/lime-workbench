<script setup>
import { computed } from 'vue';
import { asset } from '../../lib/assets.js';
import { useWorkbench } from '../../composables/useWorkbench.js';
import HomeSite from './HomeSite.vue';

const emit = defineEmits(['choose-role']);
const wb = useWorkbench();
const role = wb.currentRole;
const project = computed(() => {
  const list = wb.projectsList.value;
  return list.find(p => p.status === 'active' && p.mode === role.value.defaultProjectMode)
    || list.find(p => p.status === 'active') || list[0];
});
const milestones = computed(() => project.value?.milestones || []);
const percent = computed(() => {
  const items = milestones.value;
  if (!items.length) return project.value?.status === 'done' ? 100 : 0;
  return Math.round(items.filter(m => m.done).length / items.length * 100);
});

// Preserve manual order within each tier. Read metadata once per link, not on every comparison.
const sites = computed(() => {
  const pinned = [], suggested = [], other = [];
  for (const link of wb.state.links) {
    const meta = wb.getLinkMeta(link.url, link.id);
    if (meta.pinned) pinned.push(link);
    else if (meta.category === role.value.presetCategory) suggested.push(link);
    else other.push(link);
    if (pinned.length === 6) break;
  }
  return [...pinned, ...suggested, ...other].slice(0, 6);
});
</script>

<template>
  <section class="panel glass rim card role-hub-card">
    <div class="panel-head">
      <h2 class="panel-title">
        <img :src="asset(`assets/icons/${role.icon}.svg`)" alt="" />{{ role.workspaceLabel }}
      </h2>
      <button class="btn btn-ghost btn-sm" type="button" @click="emit('choose-role')">
        切换身份<img :src="asset('assets/icons/chevron-down.svg')" alt="" />
      </button>
    </div>
    <div class="role-hub-grid">
      <section class="hub-col">
        <header>
          <h3>{{ role.projectTermLabel }}</h3>
          <button class="btn btn-text" type="button" @click="wb.goto('projects')">项目看板</button>
        </header>
        <template v-if="project">
          <div class="project-name">
            <strong :title="project.name">{{ project.name }}</strong>
            <span class="numeric">{{ percent }}%</span>
          </div>
          <div class="progress"><i :style="{ width: `${percent}%` }"></i></div>
          <label v-for="ms in milestones.slice(0, 3)" :key="ms.id" :class="{ done: ms.done }">
            <input class="checkbox" type="checkbox" :checked="ms.done" @change="wb.toggleProjectMilestone(project.id, ms.id)" />
            <span>{{ ms.text }}</span>
          </label>
        </template>
        <div v-else class="hub-empty">
          <p>还没有项目</p>
          <div class="hub-actions">
            <button class="btn btn-soft btn-sm" type="button" @click="wb.goto('projects')">创建项目</button>
            <button class="btn btn-ghost btn-sm" type="button" @click="wb.seedRoleSampleProjects()">载入示例</button>
          </div>
        </div>
      </section>
      <section class="hub-col">
        <header>
          <h3>常用工具</h3>
          <button type="button" class="btn btn-text" @click="wb.goto('toolbox')">工具箱</button>
        </header>
        <div class="hub-actions">
          <button
            v-for="tool in role.homeTools" :key="tool.id" type="button" class="hub-tool-btn"
            @click="wb.openToolbox(tool.group, tool.id)"
          >{{ tool.label }}</button>
          <button type="button" class="hub-tool-btn" @click="wb.goto('notes')">知识笔记库</button>
        </div>
      </section>
      <section class="hub-col">
        <header>
          <h3>常用网站 <span v-if="wb.state.links.length" class="numeric">{{ wb.state.links.length }}</span></h3>
          <button class="btn btn-text" type="button" @click="wb.goto('bookmarks')">网址导航</button>
        </header>
        <div v-if="sites.length" class="hub-sites-grid">
          <HomeSite v-for="link in sites" :key="link.id" class="hub-site-chip" :link="link" compact />
        </div>
        <div v-else class="hub-empty">
          <p>可按「{{ role.name }}」添加常用网站</p>
          <button
            class="btn btn-soft btn-sm" type="button"
            @click="wb.applyRoleFrame(role.id, { applyLayout: false, seedLinks: true })"
          >导入精选网站</button>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.role-hub-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.hub-col { min-width: 0; font-size: var(--text-sm); }
.hub-col:not(:last-child) { padding-right: var(--s5); }
.hub-col + .hub-col { padding-left: var(--s5); border-left: 1px solid var(--line); }
header, .project-name, label, .hub-actions { display: flex; align-items: center; gap: var(--s2); }
header, .project-name { justify-content: space-between; }
header { margin-bottom: var(--s2); }
h3 { font-size: var(--text-body); font-weight: 650; }
h3 span { color: var(--muted); font-size: var(--text-meta); margin-left: var(--s1); }
.project-name strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.project-name span { color: var(--brand-deep); }
.progress { margin: var(--s2) 0; height: 5px; border-radius: 5px; background: var(--surface-soft); }
.progress i { display: block; height: 100%; border-radius: inherit; background: var(--brand); }
label { cursor: pointer; padding-block: var(--s1); overflow-wrap: anywhere; }
label input { margin: 0; flex: none; }
.done span { color: var(--muted); text-decoration: line-through; }
.hub-empty { display: grid; justify-items: start; gap: var(--s3); color: var(--muted); }
.hub-actions { flex-wrap: wrap; }
.hub-tool-btn {
  min-height: 32px; padding: var(--s1) 10px; text-align: left; color: var(--ink-soft);
  background: var(--surface-soft); border: 1px solid transparent; border-radius: 8px;
}
.hub-tool-btn:hover { color: var(--brand-deep); border-color: var(--brand); background: var(--brand-pale); }
.hub-sites-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s1); }
@container home-card (max-width: 800px) {
  .role-hub-grid { grid-template-columns: minmax(0, 1fr); }
  .hub-col:not(:last-child) { padding: 0 0 var(--s3); }
  .hub-col + .hub-col { padding: var(--s2) 0 var(--s3); border: 0; border-top: 1px solid var(--line); }
  .hub-col:last-child { padding-bottom: 0; }
  header { margin-bottom: var(--s1); }
  .hub-empty { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s2); }
}
</style>
