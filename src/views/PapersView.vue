<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { FileText, Pencil, Plus, Scissors, Search, Trash2, Type, X } from 'lucide-vue-next'
import AppModal from '../components/AppModal.vue'
import ImportDialog from '../components/papers/ImportDialog.vue'
import PaperRegionDialog from '../components/papers/PaperRegionDialog.vue'
import { deletePaper, questionCountByPaper, state, ui, updatePaper } from '../store'
import { disposePaperSource } from '../utils/source'
import { toast } from '../composables/toast'
import { subjectName } from '../utils/label'
import { isPaperRegionEditable } from '../utils/paperRegions'
import type { Paper } from '../types'

const route = useRoute()
const router = useRouter()

const keyword = ref('')
const sortBy = ref<'new' | 'title' | 'year'>('new')
const importOpen = ref(false)
const editingPaper = ref<Paper | null>(null)
const regionPaper = ref<Paper | null>(null)
const pendingDelete = ref<Paper | null>(null)
const savingEdit = ref(false)
const editSubjectTouched = ref(false)
const editForm = reactive({ title: '', year: new Date().getFullYear(), subject: '', grade: '' })

const editSubjectMissing = computed(() => !editForm.subject.trim())

const papers = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  const list = state.papers.filter((paper) => {
    if (!kw) return true
    return `${paper.title} ${paper.subject} ${paper.grade}`.toLowerCase().includes(kw)
  })
  if (sortBy.value === 'title') return [...list].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
  if (sortBy.value === 'year')
    return [...list].sort((a, b) => b.year - a.year || b.created_at.localeCompare(a.created_at))
  return [...list].sort((a, b) => b.created_at.localeCompare(a.created_at))
})

const totalQuestions = computed(() => state.questions.length)
const totalKnowledge = computed(() => new Set(state.questions.flatMap((question) => question.knowledge)).size)

function questionCount(paperId: number): number {
  return questionCountByPaper.value.get(paperId) ?? 0
}

function formatDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function continueCut(paperId: number): void {
  ui.activePaperId = paperId
  void router.push(`/papers/${paperId}/cut`)
}

function onImported(paperId: number): void {
  importOpen.value = false
  continueCut(paperId)
}

function openRegionEditor(paper: Paper): void {
  regionPaper.value = paper
}

function openEdit(paper: Paper): void {
  editingPaper.value = paper
  editSubjectTouched.value = false
  editForm.title = paper.title
  editForm.year = paper.year
  editForm.subject = paper.subject
  editForm.grade = paper.grade
}

async function saveEdit(): Promise<void> {
  const target = editingPaper.value
  if (!target) return
  if (!editForm.title.trim()) {
    toast('试卷标题不能为空', 'warning')
    return
  }
  if (editSubjectMissing.value) {
    editSubjectTouched.value = true
    toast('请填写学科', 'warning')
    return
  }
  savingEdit.value = true
  try {
    await updatePaper(target.id, {
      title: editForm.title.trim(),
      year: Number(editForm.year) || target.year,
      subject: editForm.subject.trim(),
      grade: editForm.grade.trim()
    })
    toast('试卷信息已更新', 'success')
    editingPaper.value = null
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    savingEdit.value = false
  }
}

async function confirmDelete(): Promise<void> {
  const target = pendingDelete.value
  if (!target) return
  await deletePaper(target.id)
  await disposePaperSource(target.id)
  pendingDelete.value = null
  toast('已删除该试卷及关联题目', 'success')
}

function openImport(): void {
  importOpen.value = true
}

function onImportVisibility(open: boolean): void {
  importOpen.value = open
  if (!open && route.query.import === '1') void router.replace('/papers')
}

watch(
  () => route.query.import,
  (value) => {
    if (value === '1') importOpen.value = true
  }
)

onMounted(() => {
  if (route.query.import === '1') importOpen.value = true
})
</script>

<template>
  <div class="view">
    <div class="workspace papers-page">
      <div class="papers-toolbar">
        <div class="search-box papers-search">
          <Search :size="15" class="search-icon" />
          <input v-model="keyword" class="search-input" placeholder="搜索试卷标题、学科或年级…" />
          <button v-if="keyword" class="clear-btn" title="清空搜索" @click="keyword = ''"><X :size="13" /></button>
        </div>
        <select v-model="sortBy" class="select papers-sort">
          <option value="new">最近导入</option>
          <option value="title">按标题</option>
          <option value="year">按年份</option>
        </select>
        <div class="toolbar-spacer" />
        <button class="btn btn-primary" @click="openImport"><Plus :size="14" /> 导入试卷</button>
      </div>

      <div class="papers-stats">
        <span class="stat-chip"
          >试卷 <strong>{{ state.papers.length }}</strong></span
        >
        <span class="stat-chip"
          >题目 <strong>{{ totalQuestions }}</strong></span
        >
        <span class="stat-chip"
          >知识点 <strong>{{ totalKnowledge }}</strong></span
        >
        <span class="hint" style="margin-left: auto">导入试卷后到切割工作台框选题目。</span>
      </div>

      <div v-if="!papers.length" class="empty papers-empty">
        <div class="empty-icon"><FileText :size="26" /></div>
        <div class="empty-title">{{ state.papers.length ? '没有匹配的试卷' : '还没有导入过试卷' }}</div>
        <div class="empty-desc">
          {{
            state.papers.length
              ? '换个关键词试试，或清空搜索条件。'
              : '导入一份 PDF、Word 或图片试卷，系统会解析每一页并生成高清预览，接着用框选把题目切进题库。'
          }}
        </div>
        <div style="display: flex; gap: 8px; margin-top: 6px">
          <button v-if="!state.papers.length" class="btn btn-primary" @click="openImport">
            <Plus :size="14" /> 导入第一份试卷
          </button>
          <button v-else class="btn" @click="keyword = ''">清空搜索</button>
        </div>
      </div>

      <div v-else class="paper-grid">
        <article v-for="paper in papers" :key="paper.id" class="paper-card">
          <div class="paper-body">
            <div class="paper-title-row">
              <span
                class="paper-type"
                :class="{
                  'is-word': paper.source_type === 'docx',
                  'is-image': paper.source_type === 'image',
                  'is-mixed': paper.source_type === 'mixed',
                  'is-pdf':
                    paper.source_type !== 'docx' && paper.source_type !== 'image' && paper.source_type !== 'mixed'
                }"
              >
                {{
                  paper.source_type === 'docx'
                    ? 'Word'
                    : paper.source_type === 'image'
                      ? '图片'
                      : paper.source_type === 'mixed'
                        ? '混合'
                        : 'PDF'
                }}
              </span>
              <div class="paper-title" :title="paper.title">{{ paper.title }}</div>
            </div>
            <div class="paper-meta">
              {{ subjectName(paper.subject) }} · {{ paper.grade || '未填年级' }} · {{ paper.year }} 年 ·
              {{ paper.page_count }} 页
            </div>
            <div class="paper-stats">
              <span class="stat-inline"
                ><strong>{{ questionCount(paper.id) }}</strong> 道题</span
              >
              <span class="stat-inline">导入于 {{ formatDate(paper.created_at) }}</span>
            </div>
            <div class="paper-actions">
              <button class="btn btn-primary btn-sm" @click="continueCut(paper.id)">
                <Scissors :size="12" /> 切题
              </button>
              <button
                v-if="isPaperRegionEditable(paper)"
                class="btn btn-ghost btn-icon paper-actions-end"
                title="修改任意区域 / 导出整卷 PDF"
                @click="openRegionEditor(paper)"
              >
                <Type :size="14" />
              </button>
              <button
                class="btn btn-ghost btn-icon"
                :class="{ 'paper-actions-end': !isPaperRegionEditable(paper) }"
                title="编辑试卷信息"
                @click="openEdit(paper)"
              >
                <Pencil :size="14" />
              </button>
              <button class="btn btn-ghost btn-icon" title="删除试卷" @click="pendingDelete = paper">
                <Trash2 :size="14" />
              </button>
            </div>
          </div>
        </article>
      </div>
    </div>

    <ImportDialog :open="importOpen" @update:open="onImportVisibility" @imported="onImported" />

    <PaperRegionDialog v-if="regionPaper" :paper="regionPaper" @close="regionPaper = null" />

    <AppModal v-if="editingPaper" title="编辑试卷信息" :width="560" @close="editingPaper = null">
      <template #description>题目编号会按新学科重新展示。</template>
      <div class="field">
        <label class="label">试卷标题</label>
        <input v-model="editForm.title" class="input" />
      </div>
      <div class="row-3">
        <div class="field">
          <label class="label">年份</label>
          <input v-model.number="editForm.year" type="number" class="input" min="1990" max="2100" />
        </div>
        <div class="field">
          <label class="label">学科</label>
          <input
            v-model="editForm.subject"
            class="input"
            :class="{ invalid: editSubjectMissing && editSubjectTouched }"
            @blur="editSubjectTouched = true"
          />
        </div>
        <div class="field">
          <label class="label">年级</label>
          <input v-model="editForm.grade" class="input" />
        </div>
      </div>
      <template #actions>
        <button class="btn" @click="editingPaper = null">取消</button>
        <button class="btn btn-primary" :disabled="savingEdit" @click="saveEdit">保存</button>
      </template>
    </AppModal>

    <AppModal v-if="pendingDelete" title="删除这份试卷？" @close="pendingDelete = null">
      <template #description>关联题目与文件会一并删除，不可恢复。</template>
      <div class="hint">
        即将删除：<strong>{{ pendingDelete.title }}</strong
        >（{{ questionCount(pendingDelete.id) }} 道题目）
      </div>
      <template #actions>
        <button class="btn" @click="pendingDelete = null">取消</button>
        <button class="btn btn-danger" @click="confirmDelete"><Trash2 :size="14" /> 确认删除</button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.papers-page {
  /* 与顶栏标题同一条左基线：内容贴住工作区左边距，不再居中留出大片空白 */
  width: 100%;
}
.papers-toolbar {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.papers-search {
  width: 300px;
}
.papers-sort {
  width: 126px;
}
.papers-stats {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
.stat-chip {
  padding: 5px 10px;
  border-radius: 8px;
  background: #fff;
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-3);
}
.stat-chip strong {
  color: var(--text);
  margin-left: 2px;
}
.papers-empty {
  min-height: 320px;
  background: #fff;
  border: 1px dashed var(--border-strong);
  border-radius: 14px;
}
.paper-grid {
  display: grid;
  /* 卡片宽度贴合底部按钮行所需宽度，不再被拉伸填满整行 */
  grid-template-columns: repeat(auto-fill, 248px);
  justify-content: start;
  gap: 14px;
}
.paper-card {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  transition:
    box-shadow 0.18s,
    transform 0.18s;
}
.paper-card:hover {
  box-shadow: var(--shadow);
  transform: translateY(-1px);
}
.paper-body {
  padding: 13px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
}
.paper-title-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.paper-type {
  flex: none;
  margin-top: 1px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--border);
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--text-2);
  background: #f4f5fa;
}
.paper-type.is-pdf {
  border-color: #f3c9c4;
  background: #fdf2f1;
  color: #b42318;
}
.paper-type.is-word {
  border-color: #c3d4f5;
  background: #eff4ff;
  color: #1d4ed8;
}
.paper-type.is-image {
  border-color: #b7e2cf;
  background: #eafaf2;
  color: #047857;
}
.paper-type.is-mixed {
  border-color: #d9c7f2;
  background: #f6f1ff;
  color: #6d28d9;
}
.paper-title {
  min-width: 0;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.45;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.paper-meta {
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.paper-stats {
  display: flex;
  gap: 12px;
  font-size: 11.5px;
  color: var(--text-3);
}
.stat-inline strong {
  color: var(--text-2);
}
.paper-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
}
/* 编辑/删除图标按钮收窄，保证按钮始终一行 */
.paper-actions .btn-icon {
  width: 26px;
  height: 26px;
}
/* 编辑与删除靠右对齐，「切题」留在左侧 */
.paper-actions .paper-actions-end {
  margin-left: auto;
}
</style>
