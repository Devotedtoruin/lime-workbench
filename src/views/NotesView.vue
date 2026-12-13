<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { asset } from '../lib/assets.js';
import { useWorkbench } from '../composables/useWorkbench.js';
import { NOTE_FOLDERS, NOTE_TEMPLATES } from '../../js/roles.js';
import { renderMarkdownSafe, noteWordStats } from '../../js/markdown.js';
import EmptyState from '../components/EmptyState.vue';

const wb = useWorkbench();

const activeFolder = ref('全部');
const query = ref('');
const foldersOpen = ref(false);
const noteList = ref(null);
const titleInput = ref(null);
const compact = window.matchMedia?.('(max-width: 1100px)');
const viewMode = ref(compact?.matches ? 'edit' : 'split');
const titleError = ref('');
const saveError = ref('');

// The editor owns the selection, not the filtered list. Pinning is an independent
// metadata transaction and must never be written back from a text snapshot.
const draft = reactive({ id: null, title: '', folder: '工作复盘', body: '' });
const saved = ref({ ...draft });
function matchesSaved(note) {
  return note?.id === saved.value.id && note.title === saved.value.title &&
    note.folder === saved.value.folder && note.body === saved.value.body;
}
const isDirty = computed(() => draft.id ? !matchesSaved(draft) : Boolean(draft.title.trim() || draft.body.trim()));

function loadIntoDraft(note) {
  titleError.value = '';
  saveError.value = '';
  draft.id = note?.id ?? null;
  draft.title = note?.title || '';
  draft.folder = note?.folder || (activeFolder.value === '全部' ? '工作复盘' : activeFolder.value);
  draft.body = note?.body || '';
  saved.value = { ...draft };
}

function saveDraft(title) {
  titleError.value = '';
  if (draft.id && !matchesSaved(findNote(draft.id))) {
    saveError.value = '原笔记已被修改或删除，未覆盖新版本。请先复制或导出草稿。';
    wb.showToast(saveError.value);
    return false;
  }
  const id = wb.saveNoteRecord({ ...draft, title });
  if (!id) {
    saveError.value = '保存失败，草稿仍在编辑器中。请重试，或先复制、导出再离开。';
    return false;
  }
  draft.id = id;
  draft.title = title;
  saved.value = { ...draft };
  saveError.value = '';
  return true;
}

function saveBeforeLeave() {
  if (!isDirty.value) return true;
  if (!saveDraft(draft.title.trim() || '未命名笔记')) return false;
  wb.showToast('已自动保存笔记');
  return true;
}

function saveCurrentNote() {
  const title = draft.title.trim();
  if (!title) {
    titleError.value = '请填写笔记标题';
    revealEditor();
    return false;
  }
  if (!saveDraft(title)) return false;
  wb.showToast('笔记已保存至知识库');
  return true;
}

function discardChanges() {
  wb.askConfirm({
    title: '放弃未保存的修改？', message: '未保存的内容将丢失。请确认已复制或导出需要保留的草稿。',
    danger: true, confirmText: '放弃修改', onConfirm: () => loadIntoDraft(findNote(draft.id))
  });
}

const enrichedNotes = computed(() =>
  (wb.state.notes || []).map(note => {
    const meta = wb.getNoteMeta(note.id);
    return {
      ...note,
      folder: meta.folder || '工作复盘',
      pinned: Boolean(meta.pinned)
    };
  })
);

const folderCounts = computed(() => {
  const map = new Map(NOTE_FOLDERS.map(f => [f, 0]));
  for (const n of enrichedNotes.value) {
    map.set(n.folder, (map.get(n.folder) || 0) + 1);
  }
  return [
    { name: '全部', count: enrichedNotes.value.length },
    ...Array.from(map.entries()).map(([name, count]) => ({ name, count }))
  ];
});

const filteredNotes = computed(() => {
  const q = query.value.trim().toLowerCase();
  const list = enrichedNotes.value.filter(n => {
    if (activeFolder.value !== '全部' && n.folder !== activeFolder.value) return false;
    if (!q) return true;
    return (
      String(n.title || '').toLowerCase().includes(q) ||
      String(n.body || '').toLowerCase().includes(q) ||
      String(n.folder || '').toLowerCase().includes(q)
    );
  });
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
});

function findNote(id) {
  return enrichedNotes.value.find(note => note.id === id);
}

function clearFilters() {
  activeFolder.value = '全部';
  query.value = '';
}

function revealEditor() {
  foldersOpen.value = false;
  nextTick(() => {
    noteList.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ behavior: 'instant', block: 'nearest' });
    titleInput.value?.focus({ preventScroll: true });
    titleInput.value?.scrollIntoView({ behavior: 'instant', block: compact?.matches ? 'start' : 'nearest' });
  });
}

function selectNote(note) {
  if (note.id !== draft.id && !saveBeforeLeave()) return false;
  // Never reload a local edit from the search result captured before saving.
  if (note.id !== draft.id || !isDirty.value) loadIntoDraft(findNote(note.id));
  revealEditor();
  return true;
}

function applyFocusedNote(target) {
  if (target?.kind !== 'note') return;
  wb.consumeFocusEntity?.(target);
  if (!(Date.now() - Number(target.ts) <= 10_000)) return;
  const hit = findNote(Number(target.id));
  if (!hit || !selectNote(hit)) return;
  if (!filteredNotes.value.some(note => note.id === hit.id)) clearFilters();
}

function resetEditor() {
  clearFilters();
  loadIntoDraft(enrichedNotes.value[0]);
}

function onBeforeUnload(event) {
  if (!saveBeforeLeave()) event.preventDefault();
}

watch(wb.focusEntity, applyFocusedNote);
watch(wb.replacementRevision, resetEditor, { flush: 'sync' });
watch([() => findNote(draft.id), isDirty], ([note, dirty]) => {
  if (draft.id && !dirty && !matchesSaved(note)) loadIntoDraft(note);
});
watch(isDirty, dirty => {
  if (dirty) window.addEventListener('beforeunload', onBeforeUnload);
  else {
    window.removeEventListener('beforeunload', onBeforeUnload);
    saveError.value = '';
  }
}, { flush: 'sync' });

let unregisterGuard;
onMounted(() => {
  resetEditor();
  applyFocusedNote(wb.focusEntity.value);
  unregisterGuard = wb.registerPageGuard(saveBeforeLeave);
  window.addEventListener('keydown', onSaveHotkey);
});
onBeforeUnmount(() => {
  unregisterGuard?.();
  window.removeEventListener('beforeunload', onBeforeUnload);
  window.removeEventListener('keydown', onSaveHotkey);
});

function onSaveHotkey(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveCurrentNote();
  }
}

function startDraft(template) {
  if (!saveBeforeLeave()) return;
  if (template) clearFilters();
  loadIntoDraft(template ? { ...template, id: null } : null);
  if (viewMode.value === 'preview') viewMode.value = 'edit';
  revealEditor();
}

const createNewBlank = () => startDraft(null);
const createFromTemplate = tpl => startDraft(tpl);

function removeSelectedNote(note) {
  if (note.id === draft.id && !saveBeforeLeave()) return;
  wb.removeNoteRecord(note.id);
  if (draft.id === note.id && !findNote(note.id)) loadIntoDraft(filteredNotes.value[0]);
}

function exportMarkdown() {
  const title = draft.title.trim() || '未命名笔记';
  const content = `# ${title}\n\n${draft.body || ''}`;
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title.replace(/[\\/:*?"<>|]/g, '_')}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  wb.showToast('已导出 Markdown 文件');
}

const wordStats = computed(() => noteWordStats(draft.body));
const renderedPreview = computed(() => renderMarkdownSafe(draft.body));

function formatTime(ts) {
  if (!ts) return '刚刚';
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
</script>

<template>
  <div class="page-shell notes-page">
    <header class="page-head">
      <div>
        <h1>知识笔记库</h1>
        <p class="sub">分笔记本整理复盘、技术沉淀与文献卡片，支持 Markdown 实时渲染与首页便签双向同步。</p>
      </div>
      <div class="head-actions">
        <button class="btn btn-primary btn-sm" type="button" @click="createNewBlank">
          <img :src="asset('assets/icons/plus.svg')" alt="" />新建空白笔记
        </button>
      </div>
    </header>

    <div class="notes-workspace">
      <!-- 左栏：笔记本分组与快速模板 -->
      <button
        type="button" class="btn btn-soft folders-toggle" aria-controls="note-folders"
        :aria-expanded="foldersOpen" @click="foldersOpen = !foldersOpen"
      >
        <span>分组与模板 · {{ activeFolder }}</span>
        <span>{{ foldersOpen ? '收起' : '展开' }}</span>
      </button>
      <aside id="note-folders" class="panel glass rim folders-pane" :class="{ 'is-open': foldersOpen }">
        <p class="pane-label">笔记本分组</p>
        <div class="folder-list">
          <button
            v-for="f in folderCounts"
            :key="f.name"
            type="button"
            class="folder-btn"
            :class="{ 'is-active': activeFolder === f.name }"
            :aria-pressed="activeFolder === f.name"
            @click="activeFolder = f.name; foldersOpen = false"
          >
            <span>{{ f.name }}</span>
            <small class="numeric">{{ f.count }}</small>
          </button>
        </div>

        <p class="pane-label pane-label-spaced">结构化模板</p>
        <div class="template-list">
          <button
            v-for="tpl in NOTE_TEMPLATES"
            :key="tpl.id"
            type="button"
            class="tpl-btn"
            @click="createFromTemplate(tpl)"
          >
            <strong>{{ tpl.label }}</strong>
            <small>{{ tpl.folder }}</small>
          </button>
        </div>
      </aside>

      <!-- 中栏：笔记检索列表 -->
      <section class="panel glass rim list-pane" aria-label="笔记列表">
        <div class="list-search">
          <input
            v-model="query"
            class="input"
            type="search"
            placeholder="检索标题或正文关键词…"
            aria-label="检索笔记"
          />
        </div>

        <EmptyState
          v-if="!enrichedNotes.length"
          icon="book-open"
          title="还没有笔记"
          text="选择模板快速新建，或直接在编辑器里开始记录。"
          action-label="新建笔记"
          @action="createNewBlank"
        />
        <div v-else-if="!filteredNotes.length" class="no-results" role="status">
          没有匹配的笔记
          <button type="button" class="btn btn-soft btn-sm" @click="clearFilters">清除筛选</button>
        </div>
        <div v-else ref="noteList" class="note-list">
          <article
            v-for="note in filteredNotes"
            :key="note.id"
            class="note-row"
            :class="{ 'is-selected': draft.id === note.id }"
          >
            <button
              type="button" class="note-open" :aria-current="draft.id === note.id ? 'true' : undefined"
              @click="selectNote(note)"
            >
              <strong>{{ note.title }}</strong>
              <span class="note-row-excerpt">{{ (note.body || '暂无正文').slice(0, 56) }}</span>
              <span class="note-row-meta">
                <span>{{ note.folder }}</span>
                <span aria-hidden="true">·</span>
                <time class="numeric">{{ formatTime(note.updatedAt || note.createdAt) }}</time>
              </span>
            </button>
            <div class="note-row-actions">
              <button
                class="btn-icon btn-xs" type="button" :aria-pressed="note.pinned"
                :title="note.pinned ? '取消置顶' : '置顶'" :aria-label="`置顶「${note.title}」`"
                @click="wb.toggleNotePin(note.id)"
              >
                <img :src="asset('assets/icons/sparkles.svg')" alt="" class="pin-img" :class="{ 'is-pinned': note.pinned }" />
              </button>
              <button
                class="btn-icon btn-xs is-danger" type="button" title="删除笔记"
                :aria-label="`删除笔记「${note.title}」`" @click="removeSelectedNote(note)"
              >
                <img :src="asset('assets/icons/trash.svg')" alt="" />
              </button>
            </div>
          </article>
        </div>
      </section>

      <!-- 右栏：Markdown 编辑器与实时预览 -->
      <section class="panel glass rim editor-pane" aria-label="笔记编辑器">
        <div class="editor-state">
          <span>{{ draft.id ? '当前笔记' : '新笔记' }}</span>
          <span id="note-status" role="status" class="sync-flag" :class="{ 'is-dirty': isDirty }">
            {{ isDirty ? '未保存修改' : (draft.id ? '已同步' : '空白草稿') }}
          </span>
        </div>
        <div v-if="saveError" class="save-error" role="alert">
          <span>{{ saveError }}</span>
          <button v-if="isDirty" class="btn btn-soft btn-sm" type="button" @click="discardChanges">放弃修改</button>
        </div>
        <div class="editor-toolbar">
          <div class="editor-title-group">
            <input
              ref="titleInput"
              v-model="draft.title"
              class="input title-input"
              :class="{ 'is-invalid': titleError }"
              aria-label="笔记标题" :aria-invalid="!!titleError"
              :aria-describedby="titleError ? 'note-title-error' : 'note-status'"
              maxlength="120"
              placeholder="输入笔记标题…"
              @input="titleError = ''"
            />
            <p v-if="titleError" id="note-title-error" class="field-error" role="alert">{{ titleError }}</p>
          </div>
          <div class="editor-controls">
            <select v-model="draft.folder" class="input folder-select" aria-label="选择笔记本分组">
              <option v-for="f in folderCounts.slice(1)" :key="f.name" :value="f.name">{{ f.name }}</option>
            </select>
            <div class="segmented">
              <button type="button" :class="{ 'is-active': viewMode === 'edit' }" :aria-pressed="viewMode === 'edit'" @click="viewMode = 'edit'">编辑</button>
              <button type="button" :class="{ 'is-active': viewMode === 'split' }" :aria-pressed="viewMode === 'split'" @click="viewMode = 'split'">分栏</button>
              <button type="button" :class="{ 'is-active': viewMode === 'preview' }" :aria-pressed="viewMode === 'preview'" @click="viewMode = 'preview'">阅读</button>
            </div>
          </div>
        </div>

        <div class="editor-body-wrap" :class="`mode-${viewMode}`">
          <textarea
            v-if="viewMode === 'edit' || viewMode === 'split'"
            v-model="draft.body"
            class="input md-textarea"
            aria-label="笔记正文" aria-describedby="note-status"
            maxlength="5000"
            placeholder="支持 # 标题、**加粗**、`代码`、- [ ] 任务清单、> 引用、[链接](https://...) 等 Markdown 语法…"
          ></textarea>
          <div
            v-if="viewMode === 'preview' || viewMode === 'split'"
            class="md-preview"
            v-html="renderedPreview"
          ></div>
        </div>

        <footer class="editor-statusbar">
          <span class="numeric status-stats">
            {{ wordStats.chars }} 字 · {{ wordStats.lines }} 行 · 约 {{ wordStats.readMinutes }} 分钟阅读
          </span>
          <div class="status-actions">
            <button class="btn btn-soft btn-sm" type="button" @click="wb.copyText(`# ${draft.title}\n\n${draft.body}`)">
              <img :src="asset('assets/icons/copy.svg')" alt="" />复制 Markdown
            </button>
            <button class="btn btn-soft btn-sm" type="button" @click="exportMarkdown">
              <img :src="asset('assets/icons/download.svg')" alt="" />导出 .md
            </button>
            <button class="btn btn-primary btn-sm" type="button" @click="saveCurrentNote">
              <img :src="asset('assets/icons/check.svg')" alt="" />{{ saveError ? '重试保存' : (draft.id ? '保存修改' : '保存到知识库') }}
            </button>
          </div>
        </footer>
      </section>
    </div>
  </div>
</template>

<style scoped>
.notes-workspace {
  display: grid;
  grid-template-columns: 200px 280px minmax(0, 1fr);
  gap: var(--shell-gap);
  align-items: stretch;
  min-height: 620px;
}
.folders-pane, .list-pane, .editor-pane {
  display: flex; flex-direction: column; min-width: 0;
}
.folders-toggle { display: none; }
.pane-label {
  margin: 0 0 8px; font-size: var(--text-2xs); font-weight: 700;
  letter-spacing: .08em; text-transform: uppercase; color: var(--muted);
}
.pane-label-spaced { margin-top: 16px; }
.pin-img { opacity: .4; transition: opacity var(--motion-fast); }
.pin-img.is-pinned { opacity: 1; }
.editor-state, .save-error, .no-results {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap;
  gap: var(--s2); font-size: var(--text-meta); color: var(--muted);
}
.editor-state { margin-bottom: var(--s2); font-weight: 650; }
.sync-flag { padding: 2px 8px; border-radius: var(--radius-pill); background: var(--surface-soft); }
.sync-flag.is-dirty { color: var(--ink); background: var(--amber-pale); box-shadow: inset 0 0 0 1px var(--amber); }
.save-error { background: var(--coral-pale); color: var(--ink); border-radius: var(--radius-control); padding: var(--s2); margin-bottom: var(--s2); }
.folder-list, .template-list { display: flex; flex-direction: column; gap: 4px; }
.folder-btn {
  display: flex; align-items: center; justify-content: space-between;
  min-height: 34px; padding: 0 10px; border-radius: 8px;
  border: 1px solid transparent; background: transparent;
  color: var(--ink-soft); font-size: var(--text-sm); font-weight: 600;
}
.folder-btn:hover { background: var(--surface-soft); color: var(--ink); }
.folder-btn span, .folders-toggle span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.folders-toggle span:last-child { flex: none; }
.folder-btn.is-active { background: var(--brand-pale); color: var(--brand-deep); border-color: color-mix(in srgb, var(--brand) 25%, transparent); }
.folder-btn small { font-size: 11px; color: var(--muted); }

.tpl-btn {
  display: flex; align-items: center; justify-content: space-between;
  min-height: 32px; padding: 0 10px; border-radius: 8px;
  border: 1px dashed var(--line-strong); background: var(--surface-soft);
  color: var(--ink-soft); font-size: 12px;
}
.tpl-btn:hover { border-color: var(--brand); background: var(--brand-pale); color: var(--brand-deep); }
.tpl-btn strong { font-weight: 600; }
.tpl-btn small { font-size: 10.5px; color: var(--muted); }

.list-search { margin-bottom: 10px; }
.note-list { display: flex; flex-direction: column; gap: 6px; overflow-y: auto; max-height: 540px; }
.note-row {
  flex: none; position: relative; min-width: 0; border-radius: var(--radius-control);
  border: 1px solid var(--line); background: var(--surface-soft);
  transition: border-color var(--motion-fast), background-color var(--motion-fast);
}
.note-row:hover { background: var(--surface); border-color: var(--line-strong); }
.note-row.is-selected {
  border-color: var(--brand); background: var(--brand-pale); box-shadow: inset 3px 0 var(--brand);
}
.note-open {
  display: block; width: 100%; padding: 10px 12px; border-radius: inherit; border: 0;
  text-align: left; color: var(--ink); background: transparent;
}
.note-open:focus-visible { outline: 2px solid var(--brand-deep); outline-offset: -3px; box-shadow: none; }
.note-open strong, .note-row-excerpt, .note-row-meta span:first-child {
  display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.note-open strong { padding-right: 60px; font-size: var(--text-body); font-weight: 650; }
.note-row-actions { display: flex; gap: 2px; position: absolute; right: 6px; top: 6px; }
.note-row-actions [aria-pressed="true"] { background: var(--surface); border-color: var(--brand); }
.note-row-excerpt { margin: 4px 0; font-size: var(--text-meta); color: var(--muted); line-height: 1.45; }
.note-row-meta { display: flex; align-items: center; gap: 6px; font-size: var(--text-2xs); color: var(--muted); }
.note-row-meta time { white-space: nowrap; }

.editor-toolbar {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding-bottom: 12px; border-bottom: 1px solid var(--line);
}
.editor-title-group { flex: 1 1 220px; min-width: 0; }
.title-input { font-size: var(--text-md); font-weight: 700; scroll-margin-top: 42px; }
.editor-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.folder-select { width: 128px; }

.editor-body-wrap {
  flex: 1; display: grid; gap: 12px; margin: 12px 0; min-height: 410px;
}
.editor-body-wrap.mode-split { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.editor-body-wrap.mode-edit, .editor-body-wrap.mode-preview { grid-template-columns: minmax(0, 1fr); }

.md-textarea {
  resize: none; height: 100%; min-height: 400px;
  font-family: var(--font-numeric); line-height: 1.65;
}
.md-preview {
  padding: 14px 16px; border-radius: var(--radius-control);
  border: 1px solid var(--line); background: var(--surface-soft);
  overflow-y: auto; overflow-wrap: anywhere; max-height: 480px; line-height: 1.7; font-size: var(--text-body);
}
.md-preview :deep(h1), .md-preview :deep(h2), .md-preview :deep(h3), .md-preview :deep(h4) {
  margin: 14px 0 6px; font-weight: 750; color: var(--ink);
}
.md-preview :deep(h1:first-child), .md-preview :deep(h2:first-child) { margin-top: 0; }
.md-preview :deep(p) { margin: 6px 0; color: var(--ink-soft); }
.md-preview :deep(ul), .md-preview :deep(ol) { margin: 6px 0 8px 18px; color: var(--ink-soft); }
.md-preview :deep(ul.md-task-list) { list-style: none; margin-left: 0; padding-left: 0; }
.md-preview :deep(ul.md-task-list li) { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
.md-preview :deep(.md-check) {
  width: 16px; height: 16px; display: inline-grid; place-items: center;
  border-radius: 4px; border: 1px solid var(--line-strong); font-size: 11px;
}
.md-preview :deep(li.is-checked .md-check) { background: var(--brand); border-color: var(--brand); color: #fff; }
.md-preview :deep(li.is-checked span:last-child) { text-decoration: line-through; color: var(--muted); }
.md-preview :deep(blockquote) {
  margin: 8px 0; padding: 6px 12px; border-left: 3px solid var(--brand);
  background: var(--surface); color: var(--muted); border-radius: 0 8px 8px 0;
}
.md-preview :deep(pre) {
  margin: 8px 0; padding: 10px 12px; border-radius: 8px;
  background: var(--surface); border: 1px solid var(--line);
  overflow-x: auto; font-size: 12px;
}
.md-preview :deep(code) { font-family: var(--font-numeric); background: var(--surface); padding: 1px 5px; border-radius: 4px; }
.md-preview :deep(a) { color: var(--brand-deep); text-decoration: underline; }
.md-preview :deep(.md-empty) { color: var(--muted); }

.editor-statusbar {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding-top: 10px; border-top: 1px solid var(--line);
  font-size: var(--text-meta); color: var(--muted);
}
.status-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-left: auto; }

@container workbench (max-width: 1000px) {
  .notes-workspace { grid-template-columns: 240px minmax(0, 1fr); min-height: auto; gap: var(--s3); }
  .folders-toggle { display: flex; grid-column: 1 / -1; justify-content: space-between; min-width: 0; }
  .folders-pane { display: none; }
  .folders-pane.is-open { display: block; grid-column: 1 / -1; }
  .folder-list, .template-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr)); }
  .notes-workspace > .panel { padding: var(--s3); }
  .editor-body-wrap.mode-split { grid-template-columns: minmax(0, 1fr); }
}
@container workbench (max-width: 680px) {
  .notes-page { gap: var(--s3); }
  .page-head { align-items: center; gap: var(--s2); }
  .page-head h1 { font-size: var(--text-lg); }
  .page-head .sub, .list-pane :deep(.empty-art) { display: none; }
  .notes-workspace { grid-template-columns: minmax(0, 1fr); gap: var(--s2); }
  .notes-page .btn, .folder-btn, .tpl-btn { min-height: 40px; }
  .folder-list { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .list-pane :deep(.empty) { padding: var(--s1); }
  .note-list { max-height: min(26dvh, 170px); }
  .note-row-actions .btn-icon { width: 36px; height: 36px; flex-basis: 36px; }
  .note-open strong { padding-right: 76px; }
  .note-row-excerpt { display: none; }
  .note-row-meta { margin-top: var(--s2); }
  .editor-controls { width: 100%; }
  .folder-select { flex: 1 1 106px; min-width: 0; padding-left: var(--s2); padding-right: 27px; }
  .segmented { flex: 1 1 auto; }
  .segmented button { flex: 1; padding: 0 var(--s2); }
  .editor-body-wrap, .md-textarea { min-height: clamp(190px, 32dvh, 360px); }
  .editor-body-wrap.mode-split { grid-template-rows: auto auto; }
  .md-preview { max-height: 36dvh; }
  .status-actions { width: 100%; }
  .status-actions .btn { flex: 1 0 auto; padding-inline: var(--s2); }
  .notes-page :is(input, textarea) { font-size: 16px; }
}
</style>
