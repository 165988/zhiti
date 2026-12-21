<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  FileDown,
  FileText,
  Layers,
  Loader2,
  Plus,
  Search,
  Trash2,
  X
} from 'lucide-vue-next'
import AppModal from '../components/AppModal.vue'
import QuestionThumb from '../components/QuestionThumb.vue'
import ComposePreviewDialog from '../components/compose/ComposePreviewDialog.vue'
import { ensureQuestion, paperOf, state } from '../store'
import { useComposeStore } from '../stores/compose'
import { toast } from '../composables/toast'
import { blobToBase64 } from '../utils/base64'
import { exportWriteFile } from '../utils/storage'
import { save } from '@tauri-apps/plugin-dialog'
import {
  COMPOSE_ANSWER_FIELD_OPTIONS,
  COMPOSE_ANSWER_POSITION_OPTIONS,
  COMPOSE_FONT_SIZE_OPTIONS,
  COMPOSE_HEADER_FLAG_OPTIONS,
  COMPOSE_PAGE_SIZE_OPTIONS,
  COMPOSE_SOURCE_POSITION_OPTIONS,
  addComposeSection,
  addComposeVolume,
  analyzeCompose,
  applyEvenScores,
  composeSerials,
  formatScore,
  moveComposeItem,
  moveComposeItemToSection,
  moveComposeSection,
  removeComposeItem,
  removeComposeSection,
  removeComposeVolume,
  roundScore,
  sectionScore,
  setSectionPerScore,
  sourceLabelOf
} from '../utils/compose'
import { exportComposePdf } from '../utils/composePdf'
import { exportComposeDocx } from '../utils/composeDocx'
import {
  QUESTION_TYPES,
  TYPE_BADGE_CLASS,
  difficultyLabel,
  type ComposeItem,
  type ComposePaper,
  type ComposeSection,
  type ComposeVolume,
  type Question,
  type QuestionSummary
} from '../types'

const store = useComposeStore()
const ready = ref(false)

onMounted(async () => {
  await store.load()
  store.ensureDraft()
  ready.value = true
})
onBeforeUnmount(() => store.flush())

const paper = computed<ComposePaper | undefined>(() => store.activePaper)
const analysis = computed(() => (paper.value ? analyzeCompose(paper.value, store.questionMap) : null))
const serials = computed(() => (paper.value ? composeSerials(paper.value) : new Map<number, number>()))
const usedIds = computed(() => new Set(paper.value?.items.map((item) => item.questionId) ?? []))

/* ------------------------------ 题库选题 ------------------------------ */

const bankKeyword = ref('')
const bankType = ref('')
const addTarget = ref<'auto' | string>('auto')

const bankQuestions = computed<QuestionSummary[]>(() => {
  const keyword = bankKeyword.value.trim().toLowerCase()
  return state.questions
    .filter((question) => {
      if (bankType.value && question.question_type !== bankType.value) return false
      if (!keyword) return true
      return `${question.text} ${question.knowledge.join(' ')} ${paperOf(question)?.title ?? ''}`
        .toLowerCase()
        .includes(keyword)
    })
    .slice(0, 80)
})

/** 目标大题被删除时回退到「自动按题型归组」 */
const effectiveTarget = computed<'auto' | string>(() => {
  if (addTarget.value === 'auto') return 'auto'
  return paper.value?.sections.some((section) => section.id === addTarget.value) ? addTarget.value : 'auto'
})

watch(
  () => paper.value?.sections.map((section) => section.id).join(','),
  () => {
    if (addTarget.value !== 'auto' && !paper.value?.sections.some((section) => section.id === addTarget.value)) {
      addTarget.value = 'auto'
    }
  }
)

function addOne(question: QuestionSummary): void {
  if (!paper.value) return
  if (usedIds.value.has(question.id)) {
    toast('这道题已在当前组卷中', 'info', 1600)
    return
  }
  const added = store.addQuestions([question.id], effectiveTarget.value)
  if (!added.length) toast('添加失败：题目可能已不在题库', 'warning')
}

function addAllFiltered(): void {
  if (!paper.value) return
  const ids = bankQuestions.value.filter((question) => !usedIds.value.has(question.id)).map((question) => question.id)
  if (!ids.length) {
    toast('当前筛选结果已全部加入', 'info', 1800)
    return
  }
  const added = store.addQuestions(ids, effectiveTarget.value)
  toast(`已加入 ${added.length} 道题`, 'success', 2000)
}

/* ------------------------------ 结构与题目 ------------------------------ */

const sectionPerScore = reactive<Record<string, number>>({})

function questionOf(id: number): QuestionSummary | undefined {
  return store.questionMap.get(id)
}

function thumbOf(item: ComposeItem): Pick<QuestionSummary, 'id' | 'image_key'> {
  return store.questionMap.get(item.questionId) ?? { id: item.questionId, image_key: null }
}

function sectionsOfVolume(volumeId: string): ComposeSection[] {
  return (paper.value?.sections ?? []).filter((section) => section.volumeId === volumeId)
}

function itemsOfSection(sectionId: string): ComposeItem[] {
  return (paper.value?.items ?? []).filter((item) => item.sectionId === sectionId)
}

function newSection(volumeId: string): void {
  if (!paper.value) return
  const section = addComposeSection(paper.value, volumeId)
  addTarget.value = section.id
  toast(`已新增「${section.title}」，可在左侧把题目加入这个大题`, 'info', 2600)
}

function newVolume(): void {
  if (!paper.value) return
  addComposeVolume(paper.value)
  paper.value.flags.volumeSection = true
}

function moveSection(section: ComposeSection, delta: -1 | 1): void {
  if (!paper.value) return
  moveComposeSection(paper.value, section.id, section.volumeId, delta)
}

function onSectionVolumeChange(sectionId: string, event: Event): void {
  if (!paper.value) return
  const volumeId = (event.target as HTMLSelectElement).value
  moveComposeSection(paper.value, sectionId, volumeId)
}

function onItemSectionChange(item: ComposeItem, event: Event): void {
  if (!paper.value) return
  const sectionId = (event.target as HTMLSelectElement).value
  moveComposeItemToSection(paper.value, item.questionId, sectionId)
}

function onScoreChange(item: ComposeItem, event: Event): void {
  const input = event.target as HTMLInputElement
  item.score = roundScore(input.value)
  input.value = formatScore(item.score)
}

function moveItem(questionId: number, delta: -1 | 1): void {
  if (!paper.value) return
  moveComposeItem(paper.value, questionId, delta)
}

function removeItem(questionId: number): void {
  if (!paper.value) return
  removeComposeItem(paper.value, questionId)
}

function sectionDraftValue(sectionId: string): number {
  return sectionPerScore[sectionId] ?? 5
}

function onSectionPerScoreInput(sectionId: string, event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(value)) sectionPerScore[sectionId] = value
}

function applySectionScore(sectionId: string): void {
  if (!paper.value) return
  if (!itemsOfSection(sectionId).length) {
    toast('该大题还没有题目', 'info', 1800)
    return
  }
  setSectionPerScore(paper.value, sectionId, sectionDraftValue(sectionId))
  toast('已把本大题所有题目设为同一分值', 'success', 1800)
}

function evenScores(): void {
  if (!paper.value) return
  if (!paper.value.items.length) return
  applyEvenScores(paper.value, 100)
  toast(`已将 ${paper.value.items.length} 道题平均分配到 100 分`, 'success', 2200)
}

/* ------------------------------ 删除确认 ------------------------------ */

const confirmState = ref<{ title: string; message: string; run: () => void } | null>(null)

function runConfirm(): void {
  confirmState.value?.run()
  confirmState.value = null
}

function deleteSection(section: ComposeSection): void {
  if (!paper.value) return
  const count = itemsOfSection(section.id).length
  confirmState.value = {
    title: '删除这个大题？',
    message: count
      ? `「${section.title}」下的 ${count} 道题也会从组卷中移除（不会删除题库里的题目）。`
      : `将删除空大题「${section.title}」。`,
    run: () => {
      if (paper.value) removeComposeSection(paper.value, section.id)
    }
  }
}

function deleteVolume(volume: ComposeVolume): void {
  if (!paper.value || paper.value.volumes.length <= 1) return
  const sections = sectionsOfVolume(volume.id)
  const count = sections.reduce((sum, section) => sum + itemsOfSection(section.id).length, 0)
  confirmState.value = {
    title: '删除这个分卷？',
    message: connectedMessage(volume, sections.length, count),
    run: () => {
      if (paper.value) removeComposeVolume(paper.value, volume.id)
    }
  }
}

function connectedMessage(volume: ComposeVolume, sectionCount: number, itemCount: number): string {
  const name = volume.title.trim() || '未命名分卷'
  return itemCount
    ? `「${name}」下 ${sectionCount} 个大题、${itemCount} 道题也会一并从组卷中移除（不会删除题库里的题目）。`
    : `「${name}」下 ${sectionCount} 个大题会一并删除。`
}

/* ------------------------------ 草稿管理 ------------------------------ */

function onDraftChange(event: Event): void {
  store.selectPaper((event.target as HTMLSelectElement).value)
}

function newDraft(): void {
  store.newPaper()
  toast('已新建一份组卷草稿', 'success', 1800)
}

function duplicateDraft(): void {
  if (!store.activeId) return
  const copy = store.duplicatePaper(store.activeId)
  if (copy) toast('已复制当前组卷草稿', 'success', 1800)
}

function deleteDraft(): void {
  const current = paper.value
  if (!current) return
  confirmState.value = {
    title: '删除这份组卷草稿？',
    message: `「${current.title || '未命名组卷'}」的草稿会被删除，题库里的题目不受影响。`,
    run: () => {
      store.removePaper(current.id)
      store.ensureDraft()
    }
  }
}

/* ------------------------------ 预览与导出 ------------------------------ */

const previewOpen = ref(false)
const exporting = ref<'' | 'pdf' | 'docx'>('')
const exportStatus = ref('')

const pageHint = computed(() => {
  const option = COMPOSE_PAGE_SIZE_OPTIONS.find((item) => item.value === paper.value?.options.pageSize)
  return option?.hint ?? ''
})

function barWidth(count: number, total: number): string {
  if (!total) return '0%'
  return `${Math.max(4, Math.round((count / total) * 100))}%`
}

function sourceOf(questionId: number): string {
  const question = store.questionMap.get(questionId)
  return question ? sourceLabelOf(question, state.papers) : ''
}

/** 与题目导出相同：本地 IPC 并行 4 路加载完整题目（含图片与题目文档） */
async function loadFullQuestions(ids: number[]): Promise<Map<number, Question>> {
  const slots: (Question | undefined)[] = new Array(ids.length)
  let cursor = 0
  let completed = 0
  const worker = async (): Promise<void> => {
    while (cursor < ids.length) {
      const index = cursor
      cursor += 1
      const question = await ensureQuestion(ids[index])
      if (question) slots[index] = JSON.parse(JSON.stringify(question)) as Question
      completed += 1
      exportStatus.value = `正在准备题目 ${completed}/${ids.length}…`
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, () => worker()))
  const map = new Map<number, Question>()
  for (const question of slots) {
    if (question) map.set(question.id, question)
  }
  return map
}

async function runExport(kind: 'pdf' | 'docx'): Promise<void> {
  const target = paper.value
  if (!target || exporting.value) return
  if (!target.items.length) {
    toast('请先从左侧题库添加题目', 'warning')
    return
  }
  exporting.value = kind
  exportStatus.value = '正在准备题目…'
  try {
    const ids = target.items.map((item) => item.questionId)
    const questionMap = await loadFullQuestions(ids)
    if (!questionMap.size) {
      toast('组卷里的题目都已不在题库，无法导出', 'warning')
      return
    }
    const hooks = {
      sourceOf,
      onProgress: (progress: { label?: string; done: number; total: number }) => {
        exportStatus.value = progress.label || `正在排版 ${progress.done}/${progress.total} 题…`
      }
    }
    const result =
      kind === 'pdf'
        ? await exportComposePdf(target, questionMap, hooks)
        : await exportComposeDocx(target, questionMap, hooks)
    exportStatus.value = '请选择保存位置…'
    const ext = result.filename.split('.').pop()?.toLowerCase() || kind
    const path = await save({
      defaultPath: result.filename,
      filters: [{ name: kind === 'pdf' ? 'PDF' : 'Word 文档', extensions: [ext] }]
    })
    if (!path) return
    exportStatus.value = '正在写入文件…'
    await exportWriteFile(path, await blobToBase64(result.blob))
    toast(`已导出到：${path}`, 'success', 5000)
    if (result.warnings.length) {
      const detail = result.warnings.slice(0, 2).join('；')
      toast(result.warnings.length > 2 ? `${detail} 等 ${result.warnings.length} 条提示` : detail, 'warning', 6400)
    }
  } catch (error) {
    toast('导出失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    exporting.value = ''
    exportStatus.value = ''
  }
}
</script>

<template>
  <div class="compose-view">
    <div v-if="!ready || !paper" class="compose-loading">
      <Loader2 :size="18" class="spin" />
      <span>正在加载组卷草稿…</span>
    </div>

    <template v-else>
      <div class="compose-toolbar">
        <div class="toolbar-group">
          <Layers :size="15" />
          <span class="draft-label">组卷草稿</span>
          <select class="select draft-select" :value="store.activeId" @change="onDraftChange">
            <option v-for="item in store.papers" :key="item.id" :value="item.id">
              {{ item.title || '未命名组卷' }}（{{ item.items.length }} 题）
            </option>
          </select>
          <button class="btn btn-sm" @click="newDraft"><Plus :size="13" /> 新建</button>
          <button class="btn btn-sm" @click="duplicateDraft"><Copy :size="13" /> 复制</button>
          <button class="btn btn-sm btn-ghost" @click="deleteDraft"><Trash2 :size="13" /> 删除</button>
        </div>
        <div class="toolbar-spacer" />
        <span class="save-state">
          <Check v-if="!store.saving" :size="12" />
          {{ store.saving ? '正在保存…' : '已自动保存' }}
        </span>
        <button class="btn btn-sm" @click="previewOpen = true"><Eye :size="13" /> 版式预览</button>
        <button class="btn btn-sm btn-primary" :disabled="!!exporting || !paper.items.length" @click="runExport('pdf')">
          <Loader2 v-if="exporting === 'pdf'" :size="13" class="spin" />
          <FileText v-else :size="13" />
          导出 PDF
        </button>
        <button
          class="btn btn-sm btn-primary"
          :disabled="!!exporting || !paper.items.length"
          @click="runExport('docx')"
        >
          <Loader2 v-if="exporting === 'docx'" :size="13" class="spin" />
          <FileDown v-else :size="13" />
          导出 Word
        </button>
      </div>
      <div v-if="exporting" class="export-progress">{{ exportStatus || '正在导出…' }}</div>

      <div class="compose-grid">
        <!-- 左：题库选题 -->
        <section class="compose-pane pane-bank">
          <div class="pane-title">
            题库选题 <span class="hint">共 {{ state.questions.length }} 题</span>
          </div>
          <div class="search-box">
            <Search :size="14" class="search-icon" />
            <input v-model="bankKeyword" class="input search-input" placeholder="搜索题干、知识点或来源…" />
          </div>
          <div class="bank-filters">
            <select v-model="bankType" class="select" title="按题型筛选">
              <option value="">全部题型</option>
              <option v-for="type in QUESTION_TYPES" :key="type" :value="type">{{ type }}</option>
            </select>
            <select v-model="addTarget" class="select" title="新加入的题目放到哪个大题">
              <option value="auto">自动按题型归组</option>
              <option v-for="section in paper.sections" :key="section.id" :value="section.id">
                加入：{{ section.title || '未命名大题' }}
              </option>
            </select>
          </div>
          <div class="bank-list">
            <div v-if="!bankQuestions.length" class="empty-block">
              没有匹配的题目。先到「试卷库」导入试卷并切割，题目会自动出现在这里。
            </div>
            <div
              v-for="question in bankQuestions"
              :key="question.id"
              class="bank-row"
              :class="{ added: usedIds.has(question.id) }"
            >
              <div class="bank-thumb"><QuestionThumb :question="question" /></div>
              <div class="bank-info">
                <div class="bank-text" :title="question.text">{{ question.text || '（无题干文字）' }}</div>
                <div class="bank-meta">
                  <span class="badge" :class="TYPE_BADGE_CLASS[question.question_type] || 'badge-gray'">
                    {{ question.question_type }}
                  </span>
                  <span class="hint">{{ difficultyLabel(question.difficulty) }}</span>
                  <span v-if="paperOf(question)?.title" class="hint bank-source">
                    {{ paperOf(question)?.title }}
                  </span>
                </div>
              </div>
              <button
                class="btn btn-sm"
                :class="{ 'btn-primary': !usedIds.has(question.id) }"
                :disabled="usedIds.has(question.id)"
                @click="addOne(question)"
              >
                <Check v-if="usedIds.has(question.id)" :size="12" />
                <Plus v-else :size="12" />
                {{ usedIds.has(question.id) ? '已加入' : '加入' }}
              </button>
            </div>
          </div>
          <div v-if="bankQuestions.length" class="bank-footer">
            <button class="btn btn-sm" @click="addAllFiltered">当前筛选结果全部加入</button>
          </div>
        </section>

        <!-- 中：试卷结构 -->
        <section class="compose-pane pane-main">
          <div class="title-row">
            <input
              v-model="paper.title"
              class="input title-input"
              placeholder="试卷标题（如：四年级上册数学期中测试卷）"
            />
            <button class="btn btn-sm" @click="newVolume"><Plus :size="13" /> 新增分卷</button>
          </div>

          <div class="score-summary">
            <span
              >共 <strong>{{ analysis?.count ?? 0 }}</strong> 题</span
            >
            <span
              >总分 <strong>{{ formatScore(analysis?.totalScore ?? 0) }}</strong> 分</span
            >
            <button class="btn btn-sm" :disabled="!paper.items.length" @click="evenScores">平均分配至 100 分</button>
            <span v-if="analysis?.missingCount" class="warn-inline">{{ analysis.missingCount }} 题已不在题库</span>
            <span class="toolbar-spacer" />
            <span class="hint">改分值、调顺序、分大题都在这里</span>
          </div>

          <div class="panel">
            <div class="panel-head">
              <span>卷头信息</span>
              <span class="hint">各区块的显示开关在右侧「卷头显示」勾选</span>
            </div>
            <div class="form-grid">
              <label class="field">
                <span class="label">副标题</span>
                <input v-model="paper.subtitle" class="input" placeholder="如：四年级上册数学" />
              </label>
              <label class="field">
                <span class="label">保密标记</span>
                <input v-model="paper.secretMark" class="input" placeholder="保密★启用前" />
              </label>
              <label class="field">
                <span class="label">考试时长</span>
                <input v-model="paper.examDuration" class="input" placeholder="90 分钟" />
              </label>
              <label class="field">
                <span class="label">命题人</span>
                <input v-model="paper.proposer" class="input" placeholder="可留空" />
              </label>
              <label class="field field-wide">
                <span class="label">考试范围</span>
                <input v-model="paper.examRange" class="input" placeholder="如：第一至第四单元" />
              </label>
              <label class="field field-wide">
                <span class="label">注意事项</span>
                <textarea
                  v-model="paper.notice"
                  class="textarea"
                  rows="2"
                  placeholder="每行一条，如：1. 全卷满分 100 分，考试时间 90 分钟。"
                />
              </label>
            </div>
          </div>

          <div v-for="volume in paper.volumes" :key="volume.id" class="volume-card">
            <div class="volume-head">
              <input
                v-model="volume.title"
                class="input volume-title"
                placeholder="分卷标题（如：第Ⅰ卷 选择题）；留空隐藏"
              />
              <input v-model="volume.note" class="input volume-note" placeholder="分卷注释（可选）" />
              <button
                class="btn btn-ghost btn-icon"
                title="删除分卷"
                :disabled="paper.volumes.length <= 1"
                @click="deleteVolume(volume)"
              >
                <Trash2 :size="14" />
              </button>
            </div>

            <template v-for="section in sectionsOfVolume(volume.id)" :key="section.id">
              <div class="section-card">
                <div class="section-head">
                  <input v-model="section.title" class="input section-title-input" placeholder="大题标题" />
                  <select
                    class="select section-volume"
                    :value="section.volumeId"
                    title="所属分卷"
                    @change="onSectionVolumeChange(section.id, $event)"
                  >
                    <option v-for="item in paper.volumes" :key="item.id" :value="item.id">
                      {{ item.title || '未命名分卷' }}
                    </option>
                  </select>
                  <button class="btn btn-ghost btn-icon" title="上移大题" @click="moveSection(section, -1)">
                    <ChevronUp :size="14" />
                  </button>
                  <button class="btn btn-ghost btn-icon" title="下移大题" @click="moveSection(section, 1)">
                    <ChevronDown :size="14" />
                  </button>
                  <button class="btn btn-ghost btn-icon" title="删除大题" @click="deleteSection(section)">
                    <Trash2 :size="14" />
                  </button>
                </div>
                <input v-model="section.note" class="input section-note-input" placeholder="大题注释（可选）" />

                <div class="section-items">
                  <div v-if="!itemsOfSection(section.id).length" class="empty-inline">
                    该大题还没有题目，在左侧题库点「加入」。
                  </div>
                  <div
                    v-for="(item, index) in itemsOfSection(section.id)"
                    :key="item.questionId"
                    class="item-row"
                    :class="{ missing: !questionOf(item.questionId) }"
                  >
                    <span class="item-no">{{ serials.get(item.questionId) ?? '-' }}</span>
                    <div class="bank-thumb item-thumb"><QuestionThumb :question="thumbOf(item)" /></div>
                    <div class="item-info">
                      <div class="item-text">
                        {{ questionOf(item.questionId)?.text || '（题目已不在题库，导出时会跳过）' }}
                      </div>
                      <div class="item-meta">
                        <span v-if="questionOf(item.questionId)" class="badge badge-gray">
                          {{ questionOf(item.questionId)?.question_type }}
                        </span>
                        <span v-if="questionOf(item.questionId)" class="hint">
                          {{ difficultyLabel(questionOf(item.questionId)?.difficulty ?? 0) }}
                        </span>
                      </div>
                    </div>
                    <label class="score-box">
                      <input
                        class="input score-input"
                        type="number"
                        min="0.5"
                        step="0.5"
                        :value="item.score"
                        @change="onScoreChange(item, $event)"
                      />
                      <span>分</span>
                    </label>
                    <div class="item-actions">
                      <select
                        class="select move-section-select"
                        :value="item.sectionId"
                        title="移到其他大题"
                        @change="onItemSectionChange(item, $event)"
                      >
                        <option
                          v-for="targetSection in paper.sections"
                          :key="targetSection.id"
                          :value="targetSection.id"
                        >
                          {{ targetSection.title || '未命名大题' }}
                        </option>
                      </select>
                      <button
                        class="btn btn-ghost btn-icon"
                        title="上移"
                        :disabled="index === 0"
                        @click="moveItem(item.questionId, -1)"
                      >
                        <ChevronUp :size="14" />
                      </button>
                      <button
                        class="btn btn-ghost btn-icon"
                        title="下移"
                        :disabled="index === itemsOfSection(section.id).length - 1"
                        @click="moveItem(item.questionId, 1)"
                      >
                        <ChevronDown :size="14" />
                      </button>
                      <button class="btn btn-ghost btn-icon" title="移出组卷" @click="removeItem(item.questionId)">
                        <X :size="14" />
                      </button>
                    </div>
                  </div>
                </div>

                <div v-if="itemsOfSection(section.id).length" class="section-foot">
                  <span class="hint">
                    本大题 {{ itemsOfSection(section.id).length }} 题 · 共
                    {{ formatScore(sectionScore(paper, section.id)) }} 分
                  </span>
                  <span class="inline-score">
                    统一每题
                    <input
                      class="input mini-score"
                      type="number"
                      min="0.5"
                      step="0.5"
                      :value="sectionDraftValue(section.id)"
                      @input="onSectionPerScoreInput(section.id, $event)"
                    />
                    分
                    <button class="btn btn-sm" @click="applySectionScore(section.id)">应用</button>
                  </span>
                </div>
              </div>
            </template>

            <button class="btn btn-sm add-section-btn" @click="newSection(volume.id)">
              <Plus :size="13" /> 在本卷新增大题
            </button>
          </div>
        </section>

        <!-- 右：分析与导出设置 -->
        <aside class="compose-pane pane-side">
          <div class="panel">
            <div class="panel-head"><span>试卷分析</span></div>
            <template v-if="analysis">
              <div class="stat-grid">
                <div class="stat">
                  <span>总分</span><strong>{{ formatScore(analysis.totalScore) }}</strong>
                </div>
                <div class="stat">
                  <span>题量</span><strong>{{ analysis.count }}</strong>
                </div>
                <div class="stat">
                  <span>整体难度</span><strong>{{ analysis.difficultyLabel }}</strong>
                </div>
              </div>
              <div v-if="analysis.missingCount" class="warn-inline">
                {{ analysis.missingCount }} 道题已不在题库，导出时会跳过
              </div>

              <div class="analysis-block">
                <div class="analysis-title">题型分布</div>
                <div v-if="!analysis.typeDist.length" class="hint">暂无数据</div>
                <div v-for="entry in analysis.typeDist" :key="entry.type" class="dist-row">
                  <span class="dist-label">{{ entry.type }}</span>
                  <span class="dist-bar"><i :style="{ width: barWidth(entry.count, analysis.count) }" /></span>
                  <span class="dist-value">{{ entry.count }} 题 / {{ formatScore(entry.score) }} 分</span>
                </div>
              </div>

              <div class="analysis-block">
                <div class="analysis-title">难度分布</div>
                <div v-if="!analysis.difficultyDist.length" class="hint">暂无数据</div>
                <div v-for="entry in analysis.difficultyDist" :key="entry.label" class="dist-row">
                  <span class="dist-label">{{ entry.label }}</span>
                  <span class="dist-bar"><i :style="{ width: barWidth(entry.count, analysis.count) }" /></span>
                  <span class="dist-value">{{ entry.count }} 题</span>
                </div>
              </div>

              <div class="analysis-block">
                <div class="analysis-title">细目表</div>
                <div class="detail-table-wrap">
                  <table class="detail-table">
                    <thead>
                      <tr>
                        <th>题号</th>
                        <th>题型</th>
                        <th>分值</th>
                        <th>难度</th>
                        <th>知识点</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in analysis.details" :key="row.questionId" :class="{ missing: row.missing }">
                        <td>{{ row.serial }}</td>
                        <td>{{ row.questionType }}</td>
                        <td>{{ formatScore(row.score) }}</td>
                        <td>{{ row.difficultyLabel }}</td>
                        <td>{{ row.knowledge.join('、') || '—' }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </template>
          </div>

          <div class="panel">
            <div class="panel-head"><span>导出设置</span></div>
            <label class="field">
              <span class="label">纸张</span>
              <select v-model="paper.options.pageSize" class="select">
                <option v-for="option in COMPOSE_PAGE_SIZE_OPTIONS" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
              <span class="field-hint">{{ pageHint }}</span>
            </label>
            <label class="field">
              <span class="label">正文字号</span>
              <select v-model="paper.options.fontSize" class="select">
                <option v-for="option in COMPOSE_FONT_SIZE_OPTIONS" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </label>
            <label class="field">
              <span class="label">答案位置</span>
              <select v-model="paper.options.answerPosition" class="select">
                <option v-for="option in COMPOSE_ANSWER_POSITION_OPTIONS" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </label>
            <div class="field">
              <span class="label">解析内容</span>
              <div class="check-chips">
                <label
                  v-for="field in COMPOSE_ANSWER_FIELD_OPTIONS"
                  :key="field.key"
                  class="check-chip"
                  :class="{ disabled: paper.options.answerPosition === 'none' }"
                >
                  <input
                    v-model="paper.options.answerFields[field.key]"
                    type="checkbox"
                    :disabled="paper.options.answerPosition === 'none'"
                  />
                  <span>{{ field.label }}</span>
                </label>
              </div>
              <span class="field-hint">答案位置为「不显示」时，不导出答案与解析内容</span>
            </div>
            <label class="field">
              <span class="label">试题来源</span>
              <select v-model="paper.options.sourcePosition" class="select">
                <option v-for="option in COMPOSE_SOURCE_POSITION_OPTIONS" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </label>
            <label class="field">
              <span class="label">导出文件名</span>
              <input v-model="paper.options.fileName" class="input" placeholder="默认与试卷标题一致" />
            </label>
          </div>

          <div class="panel">
            <div class="panel-head"><span>卷头显示</span></div>
            <div class="check-chips">
              <label v-for="flag in COMPOSE_HEADER_FLAG_OPTIONS" :key="flag.key" class="check-chip">
                <input v-model="paper.flags[flag.key]" type="checkbox" />
                <span>{{ flag.label }}</span>
              </label>
            </div>
            <div class="hint" style="margin-top: 6px">
              主标题默认显示试卷标题；关闭某项后卷头与导出文件都不再出现该区块。
            </div>
          </div>
        </aside>
      </div>

      <ComposePreviewDialog
        v-if="previewOpen"
        :paper="paper"
        :question-map="store.questionMap"
        @close="previewOpen = false"
      />

      <AppModal
        v-if="confirmState"
        :title="confirmState.title"
        :width="440"
        :z-index="1060"
        @close="confirmState = null"
      >
        <template #description>{{ confirmState.message }}</template>
        <template #actions>
          <button class="btn" @click="confirmState = null">取消</button>
          <button class="btn btn-danger" @click="runConfirm">确认</button>
        </template>
      </AppModal>
    </template>
  </div>
</template>

<style scoped>
.compose-view {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-soft, #f6f7fb);
}
.compose-loading {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--text-3);
  font-size: 13px;
}
.compose-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 16px;
  background: #fff;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
.toolbar-group {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-2);
}
.draft-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}
.draft-select {
  max-width: 250px;
  height: 30px;
  font-size: 12.5px;
}
.save-state {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-3);
}
.export-progress {
  padding: 6px 16px;
  background: #eef2ff;
  color: #3730a3;
  font-size: 12px;
  border-bottom: 1px solid #e0e7ff;
}
.compose-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(240px, 290px) minmax(0, 1fr) minmax(270px, 320px);
  gap: 12px;
  padding: 12px;
  overflow: hidden;
}
.compose-pane {
  min-height: 0;
  overflow-y: auto;
  background: transparent;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pane-bank {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  overflow: hidden;
}
.pane-bank .search-box {
  position: relative;
  flex-shrink: 0;
}
.pane-bank .search-icon {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-3);
}
.pane-bank .search-input {
  padding-left: 28px;
}
.pane-title {
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.bank-filters {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  flex-shrink: 0;
}
.bank-filters .select {
  min-width: 0;
  font-size: 12px;
  height: 30px;
  padding: 0 6px;
}
.bank-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 -4px;
  padding: 0 4px;
}
.bank-footer {
  flex-shrink: 0;
  padding-top: 6px;
  border-top: 1px dashed var(--border);
}
.empty-block {
  padding: 18px 8px;
  font-size: 12px;
  line-height: 1.8;
  color: var(--text-3);
  text-align: center;
}
.bank-row {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fff;
}
.bank-row.added {
  background: #f8f9fc;
}
.bank-thumb {
  width: 42px;
  height: 48px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: 5px;
  overflow: hidden;
  background: #f5f6fb;
}
.bank-info {
  flex: 1;
  min-width: 0;
}
.bank-text {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.bank-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 4px;
  font-size: 11px;
}
.bank-source {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pane-main {
  padding-right: 2px;
}
.title-row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.title-input {
  font-size: 15px;
  font-weight: 600;
  height: 36px;
}
.score-summary {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 8px 12px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 9px;
  font-size: 12.5px;
  color: var(--text-2);
}
.score-summary strong {
  color: var(--text);
  font-size: 15px;
}
.warn-inline {
  color: #b45309;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 11.5px;
}
.panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.panel-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px 10px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.field-wide {
  grid-column: 1 / -1;
}
.field .label {
  font-size: 12px;
  color: var(--text-2);
}
.field .input,
.field .select,
.field .textarea {
  width: 100%;
  font-size: 12.5px;
}
.field-hint {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.5;
}
.volume-card {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.volume-head {
  display: flex;
  gap: 6px;
  align-items: center;
}
.volume-title {
  flex: 1.2;
  font-weight: 600;
  font-size: 12.5px;
}
.volume-note {
  flex: 1;
  font-size: 12px;
}
.section-card {
  border: 1px solid var(--border);
  border-radius: 9px;
  background: #fbfcff;
  padding: 9px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.section-head {
  display: flex;
  gap: 5px;
  align-items: center;
}
.section-title-input {
  flex: 1;
  font-size: 12.5px;
  font-weight: 600;
}
.section-volume {
  width: 118px;
  flex-shrink: 0;
  font-size: 11.5px;
  height: 30px;
  padding: 0 6px;
}
.section-note-input {
  font-size: 12px;
  height: 28px;
}
.section-items {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.empty-inline {
  padding: 10px 6px;
  font-size: 12px;
  color: var(--text-3);
  text-align: center;
  border: 1px dashed var(--border);
  border-radius: 7px;
  background: #fff;
}
.item-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 7px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: #fff;
}
.item-row.missing {
  background: #fff7f7;
  border-color: #fecaca;
}
.item-no {
  width: 20px;
  flex-shrink: 0;
  text-align: right;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}
.item-thumb {
  width: 34px;
  height: 40px;
}
.item-info {
  flex: 1;
  min-width: 0;
}
.item-text {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
  font-size: 11px;
}
.score-box {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11.5px;
  color: var(--text-2);
  flex-shrink: 0;
}
.score-input {
  width: 52px;
  height: 28px;
  padding: 0 4px;
  text-align: center;
  font-size: 12px;
}
.item-actions {
  display: flex;
  align-items: center;
  gap: 0;
  flex-shrink: 0;
}
.move-section-select {
  width: 88px;
  height: 28px;
  font-size: 11px;
  padding: 0 4px;
  margin-right: 2px;
}
.section-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 2px;
}
.inline-score {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-2);
}
.mini-score {
  width: 46px;
  height: 26px;
  padding: 0 4px;
  text-align: center;
  font-size: 12px;
}
.add-section-btn {
  align-self: flex-start;
}
.pane-side {
  padding-right: 2px;
}
.stat-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}
.stat {
  background: var(--bg-soft, #f6f7fb);
  border-radius: 8px;
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11px;
  color: var(--text-3);
}
.stat strong {
  font-size: 15px;
  color: var(--text);
  font-weight: 650;
}
.analysis-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.analysis-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}
.dist-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-2);
}
.dist-label {
  width: 56px;
  flex-shrink: 0;
}
.dist-bar {
  flex: 1;
  height: 6px;
  border-radius: 3px;
  background: #eef1f7;
  overflow: hidden;
}
.dist-bar i {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: var(--accent);
}
.dist-value {
  flex-shrink: 0;
  width: 100px;
  text-align: right;
  font-size: 11px;
}
.detail-table-wrap {
  max-height: 240px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 7px;
}
.detail-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}
.detail-table th,
.detail-table td {
  padding: 4px 5px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  white-space: nowrap;
}
.detail-table th {
  position: sticky;
  top: 0;
  background: #f8f9fc;
  font-weight: 600;
  color: var(--text-2);
}
.detail-table td:nth-child(5) {
  white-space: normal;
  min-width: 90px;
}
.detail-table tr.missing td {
  color: #b91c1c;
  background: #fff7f7;
}
.check-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.check-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--text-2);
  background: #fff;
  cursor: pointer;
  user-select: none;
}
.check-chip.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.check-chip input {
  margin: 0;
}
.spin {
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 1240px) {
  .compose-grid {
    grid-template-columns: minmax(220px, 250px) minmax(0, 1fr) minmax(250px, 280px);
  }
  .move-section-select {
    display: none;
  }
}
</style>
