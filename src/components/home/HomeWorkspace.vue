<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useWorkbench } from '../../composables/useWorkbench.js';
import { asset } from '../../lib/assets.js';
import { previewNoteBody, selectWorkspaceView, WORKSPACE_VIEW_LIMITS } from '../../../js/workspace.js';
import { TEXT_LIMITS } from '../../../js/state.js';
import HomeSite from './HomeSite.vue';

const props = defineProps({ kind: { type: String, required: true } });
const wb = useWorkbench();
const isNote = computed(() => props.kind === 'note');
const entityName = computed(() => isNote.value ? '便签' : '链接');
const titleInput = ref(null);
const draft = defineModel('draft', { type: Object, default: null });
const error = ref('');
const noteQuery = ref('');
const expanded = ref(new Set());
const kind = computed(() => isNote.value ? 'notes' : 'links');
const pageSize = WORKSPACE_VIEW_LIMITS[kind.value];
const limit = ref(pageSize);
const view = computed(() => selectWorkspaceView(wb.state[kind.value], {
  kind: kind.value, query: noteQuery.value, limit: limit.value
}));
const notes = computed(() => view.value.records.map(note => ({
  note, preview: previewNoteBody(note.body, { maxChars: 140 })
})));
const noteDate = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
watch(noteQuery, () => { limit.value = pageSize; });

function edit(item = {}) {
  draft.value = { id: item.id ?? null, title: item.title || '', body: item.body || '', url: item.url || '' };
  error.value = '';
  nextTick(() => titleInput.value?.focus());
}
function save() {
  const { id, title, body, url } = draft.value;
  if (isNote.value && !title.trim() && !body.trim()) { error.value = '请填写便签标题或内容'; return; }
  if (!isNote.value && (!title.trim() || !url.trim())) { error.value = '请填写链接名称和 URL'; return; }
  const saved = isNote.value ? wb.saveNoteRecord({ id, title, body }) : wb.saveLinkRecord({ id, title, url });
  if (!saved) {
    error.value = wb.toastMessage.value || `${entityName.value}保存失败`;
    return;
  }
  wb.showToast(`${entityName.value}已保存`);
  if (!id) noteQuery.value = '';
  draft.value = null;
}
function prefill() {
  const item = wb.consumePrefill(props.kind);
  if (item) edit(item);
}
onMounted(prefill);
watch(() => wb.prefillState.kind, kind => { if (kind === props.kind) prefill(); });
</script>

<template>
  <section class="panel glass rim card" :class="isNote ? 'notes-panel' : 'workspace-links'">
    <div class="panel-head">
      <h2 class="panel-title">
        <img :src="asset(`assets/icons/${isNote ? 'sticky-note' : 'tags'}.svg`)" alt="" />工作{{ entityName }}
        <span v-if="view.total" class="badge numeric">{{ view.total }}</span>
      </h2>
      <div class="panel-actions">
        <button class="btn btn-text" type="button" @click="wb.goto(isNote ? 'notes' : 'bookmarks')">
          {{ isNote ? '笔记库' : '网址导航' }}
        </button>
        <button v-if="!draft" class="btn btn-soft btn-sm" type="button" :aria-label="`新建${entityName}`" @click="edit()">
          <img :src="asset('assets/icons/plus.svg')" alt="" />新建
        </button>
      </div>
    </div>
    <form v-if="draft" class="inline-editor" novalidate @submit.prevent="save" @input="error = ''">
      <input
        ref="titleInput" v-model="draft.title" class="input" type="text"
        :placeholder="isNote ? '便签标题' : '链接名称'" :aria-label="isNote ? '便签标题' : '链接名称'"
        :maxlength="isNote ? TEXT_LIMITS.noteTitle : TEXT_LIMITS.linkTitle"
      />
      <textarea v-if="isNote" v-model="draft.body" class="input" :maxlength="TEXT_LIMITS.noteBody" placeholder="便签内容" aria-label="便签内容" rows="3"></textarea>
      <input v-else v-model="draft.url" class="input" type="url" :maxlength="TEXT_LIMITS.linkUrl" placeholder="https://…" aria-label="链接网址" />
      <p v-if="error" class="field-error" role="alert">{{ error }}</p>
      <div class="inline-actions">
        <button class="btn btn-ghost btn-sm" type="button" @click="draft = null">取消</button>
        <button class="btn btn-primary btn-sm" type="submit">保存{{ entityName }}</button>
      </div>
    </form>
    <template v-if="isNote">
      <input
        v-if="wb.state.notes.length > 1 || noteQuery" v-model="noteQuery" class="input note-search-input"
        type="search" placeholder="搜索便签" aria-label="搜索便签"
      />
      <div v-if="notes.length" class="notes-masonry">
        <article v-for="{ note, preview } in notes" :key="note.id" class="note">
          <div class="note-head">
            <h3>{{ note.title }}</h3>
            <div v-if="!draft" class="note-tools">
              <button
                class="btn-icon btn-xs" type="button" title="复制便签" aria-label="复制便签"
                @click="wb.copyText(note.body ? `${note.title}\n${note.body}` : note.title)"
              ><img :src="asset('assets/icons/copy.svg')" alt="" /></button>
              <button class="btn-icon btn-xs" type="button" aria-label="编辑便签" title="编辑便签" @click="edit(note)">
                <img :src="asset('assets/icons/pencil.svg')" alt="" />
              </button>
              <button class="btn-icon btn-xs is-danger" type="button" aria-label="删除便签" title="删除便签" @click="wb.removeNoteRecord(note.id)">
                <img :src="asset('assets/icons/trash.svg')" alt="" />
              </button>
            </div>
          </div>
          <p v-if="note.body">{{ expanded.has(note.id) ? note.body : preview.text }}</p>
          <button
            v-if="preview.truncated" class="btn btn-text" type="button" :aria-expanded="expanded.has(note.id)"
            @click="expanded.has(note.id) ? expanded.delete(note.id) : expanded.add(note.id)"
          >{{ expanded.has(note.id) ? '收起' : '展开全文' }}</button>
          <small>{{ noteDate.format(note.updatedAt) }} · {{ wb.getNoteMeta(note.id).folder }}</small>
        </article>
      </div>
      <p v-else-if="!draft" class="hint">{{ noteQuery ? '没有匹配的便签' : '暂无便签，随手记下灵感或会议要点。' }}</p>
    </template>
    <div v-else-if="view.total" class="links-grid">
      <div v-for="(link, index) in view.records" :key="link.id" class="link-card">
        <HomeSite class="link-main" :link="link" />
        <div v-if="!draft" class="link-tools">
          <button
            class="btn-icon btn-xs pin" type="button" aria-label="置顶此网站" title="切换置顶"
            :aria-pressed="wb.getLinkMeta(link.url, link.id).pinned" @click="wb.toggleLinkPin(link.url, link.id)"
          ><img :src="asset('assets/icons/sparkles.svg')" alt="" /></button>
          <template v-if="wb.state.links.length > 1">
            <button class="btn-icon btn-xs" type="button" title="前移" aria-label="前移链接" :disabled="index === 0" @click="wb.moveLinkRecord(link.id, -1)">
              <img :src="asset('assets/icons/chevron-left.svg')" alt="" />
            </button>
            <button class="btn-icon btn-xs" type="button" title="后移" aria-label="后移链接" :disabled="index === view.total - 1" @click="wb.moveLinkRecord(link.id, 1); limit = Math.max(limit, index + 2)">
              <img :src="asset('assets/icons/chevron-right.svg')" alt="" />
            </button>
          </template>
          <button class="btn-icon btn-xs" type="button" title="编辑链接" aria-label="编辑链接" @click="edit(link)">
            <img :src="asset('assets/icons/pencil.svg')" alt="" />
          </button>
          <button class="btn-icon btn-xs is-danger" type="button" title="删除链接" aria-label="删除链接" @click="wb.removeLinkRecord(link.id)">
            <img :src="asset('assets/icons/trash.svg')" alt="" />
          </button>
        </div>
      </div>
    </div>
    <p v-else-if="!draft" class="hint">保存常用网址，在这里快速打开。</p>
    <button v-if="view.visible < view.matched" type="button" class="btn btn-text more" @click="limit += pageSize">
      更多{{ entityName }}（剩余 {{ view.matched - view.visible }} 条）
    </button>
  </section>
</template>

<style scoped>
.inline-editor { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s2); margin-bottom: var(--s3); }
.inline-actions, .panel-actions { display: flex; justify-content: flex-end; gap: var(--s2); }
.hint { font-size: var(--text-sm); color: var(--muted); padding-block: var(--s2); }
.notes-masonry { columns: 220px; column-gap: var(--s3); }
.note-search-input { margin-bottom: var(--s3); min-height: 32px; padding: 6px 10px; font-size: var(--text-sm); }
.note { break-inside: avoid; padding: var(--s3); border-radius: var(--radius-control); margin-bottom: var(--s2); background: var(--surface-soft); overflow-wrap: anywhere; }
.note h3 { font-size: var(--text-body); }
.note p { font-size: var(--text-sm); white-space: pre-wrap; margin: var(--s1) 0; color: var(--ink-soft); }
.note small { display: block; color: var(--muted); font-size: var(--text-2xs); }
.more { display: flex; margin: var(--s2) auto 0; }
.note-head, .link-card, .link-tools, .note-tools { display: flex; align-items: center; }
.note-head { justify-content: space-between; gap: var(--s2); }
.note-tools { flex: none; }
.links-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr)); column-gap: var(--s4); }
.link-card { gap: var(--s1); flex-wrap: wrap; border-bottom: 1px solid var(--line); padding: var(--s1) 0; }
.link-card:last-child { border: 0; }
.link-main { flex: 1 1 135px; }
.link-tools { flex-wrap: wrap; margin-left: auto; }
.pin[aria-pressed="true"] { background: var(--brand-pale); border-color: var(--brand); }
@media (pointer: coarse) {
  .btn-icon.btn-xs { width: 36px; height: 36px; flex-basis: 36px; }
}
</style>
