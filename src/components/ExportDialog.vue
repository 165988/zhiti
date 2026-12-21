<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  GripVertical,
  Loader2,
  Package,
  Plus,
  Search,
  Sparkles,
  X
} from 'lucide-vue-next'
import { exportQuestions, FORMAT_LABELS, type ExportFormat } from '../utils/exporters'
import { blobToBase64 } from '../utils/base64'
import { exportWriteFile } from '../utils/storage'
import { save } from '@tauri-apps/plugin-dialog'
import {
  aiRoute,
  batchLayout,
  beginBatchLayout,
  ensureQuestion,
  paperOf,
  questionIndexInPaper,
  resetBatchLayout,
  state,
  ui,
  updateQuestion
} from '../store'
import { questionTag } from '../utils/label'
import { recognizeQuestionLayout } from '../utils/layout'
import { buildLayoutImage } from '../utils/layoutImage'
import { toast } from '../composables/toast'
import AppModal from '../components/AppModal.vue'
import QuestionThumb from '../components/QuestionThumb.vue'
import { useExportPreferences } from '../stores/preferences'
import { difficultyLabel, type ExportOptions, type Question, type QuestionSummary } from '../types'

const emit = defineEmits<{ close: [] }>()
const preferences = useExportPreferences()
const format = computed({
  get: () => preferences.format,
  set: (value: ExportFormat) => {
    preferences.format = value
  }
})
const exporting = ref(false)
const exportingLabel = ref('')
const dragIndex = ref<number | null>(null)
const showLibrary = ref(false)
const libraryKeyword = ref('')
const preflightOpen = ref(false)
const missingPreviewId = ref<number | null>(null)
const contentBusyId = ref<number | null>(null)
const contentGeneratingAll = ref(false)
const contentErrors = reactive<Record<number, string>>({})
const titleEdited = ref(false)
const subtitleEdited = ref(false)

const options = reactive<ExportOptions>({
  title: '',
  subtitle: '',
  showAnswer: false,
  onePerPage: false,
  showNumber: false,
  pageSize: 'a4',
  margin: 18,
  scale: 1,
  fileName: ''
})

// 只记住排版相关设置；标题/副标题/文件名按当前选题自动生成，避免带出上一份试卷的标题。
// watch 必须在 setup 同步顶层注册：放在 onMounted 的 await 之后会脱离组件作用域，卸载时无法销毁。
let restoringPrefs = false
watch(format, () => preferences.save())
watch(
  options,
  () => {
    if (restoringPrefs) return
    Object.assign(preferences.options, {
      showAnswer: options.showAnswer,
      onePerPage: options.onePerPage,
      showNumber: options.showNumber,
      pageSize: options.pageSize,
      margin: options.margin,
      scale: options.scale
    })
    preferences.save()
  },
  { deep: true }
)

onMounted(async () => {
  await preferences.load()
  restoringPrefs = true
  Object.assign(options, preferences.options)
  await nextTick()
  restoringPrefs = false
})

onBeforeUnmount(() => preferences.flush())

const formats: { key: ExportFormat; label: string; desc: string; icon: typeof FileText }[] = [
  { key: 'pdf', label: FORMAT_LABELS.pdf, desc: '与题目文档同一套版式，公式与图形清晰', icon: FileText },
  { key: 'zip', label: FORMAT_LABELS.zip, desc: '全部题目原图 + 清单，便于归档', icon: Package }
]

const currentFormat = computed(() => formats.find((item) => item.key === format.value))

const selectedQuestions = computed(() =>
  ui.exportIds.map((id) => state.questions.find((q) => q.id === id)).filter((q): q is NonNullable<typeof q> => !!q)
)

const libraryQuestions = computed(() => {
  const kw = libraryKeyword.value.trim().toLowerCase()
  return state.questions
    .filter((q) => !ui.exportIds.includes(q.id))
    .filter((q) => {
      if (!kw) return true
      return [q.text, q.knowledge.join(' '), paperOf(q)?.title ?? ''].join(' ').toLowerCase().includes(kw)
    })
    .slice(0, 80)
})

const missingQuestions = computed(() => selectedQuestions.value.filter((q) => !q.answer.trim()))
const missingContentQuestions = computed(() => selectedQuestions.value.filter((q) => !q.has_content))
const contentBusy = computed(() => contentBusyId.value != null || contentGeneratingAll.value)
const totalQuestions = computed(() => state.questions.length)
/** 排版使用宋体，缺失时提前提示，避免导出后才发现版式差异 */
const fontAvailable = computed(() => {
  if (typeof document === 'undefined' || !document.fonts) return true
  return document.fonts.check('16px "SimSun"')
})
/** PDF 需要题目文档；ZIP 直接导出原图 */
const contentRequired = computed(() => format.value !== 'zip')
const missingAnswerCount = computed(() => (options.showAnswer ? missingQuestions.value.length : 0))
const needsPreflight = computed(
  () => (contentRequired.value && missingContentQuestions.value.length > 0) || missingAnswerCount.value > 0
)

const defaultTitle = computed(() => {
  const papers = new Set(selectedQuestions.value.map((q) => q.paper_id))
  if (papers.size === 1) {
    const paper = state.papers.find((p) => p.id === selectedQuestions.value[0]?.paper_id)
    return paper?.title ?? ''
  }
  return selectedQuestions.value.length ? '题目精选卷' : ''
})

const defaultSubtitle = computed(() => {
  const papers = selectedQuestions.value.map((q) => paperOf(q)).filter(Boolean)
  const unique = Array.from(new Set(papers.map((p) => `${p!.subject} · ${p!.grade}`)))
  return unique.length === 1 ? unique[0] : ''
})

watch(
  defaultTitle,
  (value) => {
    if (!titleEdited.value) options.title = value
  },
  { immediate: true }
)

watch(
  defaultSubtitle,
  (value) => {
    if (!subtitleEdited.value) options.subtitle = value
  },
  { immediate: true }
)

function toggleAnswers() {
  options.showAnswer = !options.showAnswer
  if (options.showAnswer && needsPreflight.value) preflightOpen.value = true
}

function goToQuestion(question: QuestionSummary) {
  preflightOpen.value = false
  ui.pendingPaperId = question.id
  ui.activeQuestionId = question.id
  emit('close')
}

function addQuestion(id: number) {
  if (!ui.exportIds.includes(id)) ui.exportIds = [...ui.exportIds, id]
}

function removeQuestion(id: number) {
  ui.exportIds = ui.exportIds.filter((x) => x !== id)
}

function addAll() {
  ui.exportIds = state.questions.map((q) => q.id)
  toast(`已添加全部 ${ui.exportIds.length} 道题目`, 'success', 1800)
}

function clearAll() {
  ui.exportIds = []
}

function move(index: number, delta: number) {
  const target = index + delta
  if (target < 0 || target >= ui.exportIds.length) return
  const list = [...ui.exportIds]
  const [item] = list.splice(index, 1)
  list.splice(target, 0, item)
  ui.exportIds = list
}

function onDragStart(index: number) {
  dragIndex.value = index
}

function onDrop(index: number) {
  if (dragIndex.value == null || dragIndex.value === index) {
    dragIndex.value = null
    return
  }
  const list = [...ui.exportIds]
  const [item] = list.splice(dragIndex.value, 1)
  list.splice(index, 0, item)
  ui.exportIds = list
  dragIndex.value = null
}

async function doExport() {
  if (!selectedQuestions.value.length) {
    toast('请先选择需要导出的题目', 'warning')
    return
  }
  if (needsPreflight.value) {
    preflightOpen.value = true
    return
  }
  await runExport(selectedQuestions.value)
}

async function runExport(list: QuestionSummary[]) {
  exporting.value = true
  exportingLabel.value = '正在准备题目…'
  try {
    // 本地 IPC 可并行：4 路并发加载完整题目，按原顺序回填，保持导出顺序不变
    const slots: (Question | undefined)[] = new Array(list.length)
    let cursor = 0
    let completed = 0
    const prepareWorker = async (): Promise<void> => {
      while (cursor < list.length) {
        const index = cursor
        cursor += 1
        const question = await ensureQuestion(list[index].id)
        if (question) slots[index] = JSON.parse(JSON.stringify(question)) as Question
        completed += 1
        exportingLabel.value = `正在准备题目 ${completed}/${list.length}…`
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, list.length) }, () => prepareWorker()))
    const full = slots.filter((question): question is Question => !!question)
    if (!full.length) {
      toast('没有可导出的题目', 'warning')
      return
    }
    const finalOptions: ExportOptions = {
      ...options,
      title: options.title || '试卷',
      fileName: options.fileName || options.title || '试卷'
    }
    await new Promise((resolve) => setTimeout(resolve, 60))
    exportingLabel.value = '正在排版题目文档…'
    const { blob, filename, warnings } = await exportQuestions(format.value, full, finalOptions, ({ done, total }) => {
      exportingLabel.value = `正在排版第 ${Math.min(done + 1, total)}/${total} 题…`
    })
    exportingLabel.value = '请选择保存位置…'
    const ext = filename.split('.').pop()?.toLowerCase() || 'pdf'
    const path = await save({
      defaultPath: filename,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
    })
    if (!path) return
    exportingLabel.value = '正在写入文件…'
    await exportWriteFile(path, await blobToBase64(blob))
    toast(`已导出到：${path}`, 'success', 5000)
    if (warnings.length) {
      const detail = warnings.slice(0, 2).join('；')
      toast(warnings.length > 2 ? `${detail} 等 ${warnings.length} 条提示` : detail, 'warning', 6200)
    }
  } catch (error) {
    toast('导出失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    exporting.value = false
    exportingLabel.value = ''
  }
}

async function generateContent(question: QuestionSummary, fromBatch = false): Promise<void> {
  const route = aiRoute()
  if (!route) {
    toast('请先在「设置」里添加服务商并填写密钥', 'warning', 5200)
    return
  }
  // 与后台批量识别互斥，避免两条 AI 流水线同时处理同一题（重复扣费且互相覆盖）
  if (!fromBatch && batchLayout.running) {
    toast('后台批量任务正在进行，请等待完成或停止后再生成', 'warning')
    return
  }
  contentBusyId.value = question.id
  delete contentErrors[question.id]
  try {
    const full = await ensureQuestion(question.id)
    if (!full) throw new Error('题目已不存在，请刷新题库')
    const image = await buildLayoutImage(full)
    const result = await recognizeQuestionLayout(route, image)
    await updateQuestion(question.id, { content: result.content, text: result.text })
    toast(`题目文档已生成：${result.mathCount} 个公式、${result.figureCount} 个图形`, 'success', 3800)
  } catch (error) {
    contentErrors[question.id] = (error as Error).message || '生成失败'
    toast('题目文档生成失败：' + contentErrors[question.id], 'error', 6200)
  } finally {
    contentBusyId.value = null
  }
}

async function generateAllContent() {
  if (!aiRoute()) {
    toast('请先在「设置」里添加服务商并填写密钥', 'warning', 5200)
    return
  }
  if (batchLayout.running) {
    toast('后台批量任务正在进行，请等待完成或停止后再生成', 'warning')
    return
  }
  const targets = [...missingContentQuestions.value]
  if (!targets.length) return
  // 注册为批量任务：题库工具栏可见进度、可停止，且与「一键识别」互斥
  const runId = beginBatchLayout(targets.length)
  contentGeneratingAll.value = true
  try {
    let done = 0
    for (const question of targets) {
      if (!batchLayout.running || batchLayout.runId !== runId || batchLayout.stopping) break
      batchLayout.current = `${questionTag(paperOf(question)?.subject, questionIndexInPaper(question))} · 生成题目文档`
      await generateContent(question, true)
      done += 1
      batchLayout.done = done
    }
    if (!missingContentQuestions.value.length) toast('全部题目文档已生成', 'success', 3000)
  } finally {
    contentGeneratingAll.value = false
    if (batchLayout.runId === runId) resetBatchLayout()
  }
}

async function exportWithAvailableContent() {
  const list = contentRequired.value
    ? selectedQuestions.value.filter((question) => question.has_content)
    : selectedQuestions.value
  if (!list.length) {
    toast('没有可导出的题目', 'warning')
    return
  }
  const skipped = selectedQuestions.value.length - list.length
  preflightOpen.value = false
  if (skipped) toast(`已跳过 ${skipped} 道未生成题目文档的题`, 'warning', 4200)
  await runExport(list)
}
</script>

<template>
  <AppModal title="导出设置" :width="1080" :z-index="1060" @close="emit('close')">
    <div class="export-dialog">
      <div class="export-main">
        <div class="export-toolbar">
          <span class="hint"
            >已选 <strong style="color: var(--text)">{{ selectedQuestions.length }}</strong> 道题</span
          >
          <button
            class="btn btn-ghost btn-sm"
            :disabled="!totalQuestions || ui.exportIds.length === totalQuestions"
            @click="addAll"
          >
            全选题库
          </button>
          <button v-if="ui.exportIds.length" class="btn btn-ghost btn-sm" @click="clearAll">清空</button>
          <div class="toolbar-spacer" />
          <button class="btn btn-sm" :class="{ 'btn-primary': showLibrary }" @click="showLibrary = !showLibrary">
            <Plus :size="13" /> 从题库添加
            <ChevronUp v-if="showLibrary" :size="13" />
            <ChevronDown v-else :size="13" />
          </button>
        </div>

        <div v-if="showLibrary" class="library-panel">
          <div class="search-box" style="width: 100%; max-width: 420px">
            <Search
              :size="14"
              style="position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--text-3)"
            />
            <input
              v-model="libraryKeyword"
              class="input"
              style="padding-left: 30px"
              placeholder="搜索题干或知识点，快速添加题目…"
            />
          </div>
          <div v-if="!libraryQuestions.length" class="hint" style="padding: 10px 0">
            没有可添加的题目，或题库已全部选中。
          </div>
          <div v-else class="library-grid">
            <div v-for="q in libraryQuestions" :key="q.id" class="library-item">
              <QuestionThumb :question="q" />
              <div style="flex: 1; min-width: 0">
                <div class="library-text">{{ q.text || '（暂无题干文字）' }}</div>
                <div class="hint" style="font-size: 11px">
                  {{ q.question_type }} · {{ difficultyLabel(q.difficulty) }}
                </div>
              </div>
              <button class="btn btn-sm btn-primary" @click="addQuestion(q.id)"><Plus :size="12" /> 添加</button>
            </div>
          </div>
        </div>

        <div class="selected-area">
          <div v-if="!selectedQuestions.length" class="empty">
            <div class="empty-icon"><Package :size="24" /></div>
            <div class="empty-title">还没有选择题目</div>
            <div class="empty-desc">
              关闭弹窗后到题库点「选择题目」挑选，或使用上方「从题库添加」快速添加。选中的题目会按下面的顺序排版。
            </div>
            <div style="display: flex; gap: 8px; margin-top: 6px">
              <button class="btn" @click="showLibrary = true"><Plus :size="14" /> 从题库添加</button>
            </div>
          </div>

          <template v-else>
            <div class="selected-head">
              <div class="hint">拖动左侧手柄调整顺序。</div>
              <div class="hint">共 {{ selectedQuestions.length }} 题</div>
            </div>
            <div class="selected-list">
              <div
                v-for="(q, index) in selectedQuestions"
                :key="q.id"
                class="selected-row"
                :class="{ dragging: dragIndex === index }"
                draggable="true"
                @dragstart="onDragStart(index)"
                @dragover.prevent
                @drop.prevent="onDrop(index)"
                @dragend="dragIndex = null"
              >
                <div class="drag-handle"><GripVertical :size="15" /></div>
                <div class="order-badge">{{ index + 1 }}</div>
                <div class="thumb"><QuestionThumb :question="q" /></div>
                <div style="flex: 1; min-width: 0">
                  <div class="row-text">{{ q.text || '（暂无题干文字，可在题库中生成题目文档）' }}</div>
                  <div class="row-meta">
                    <span class="badge badge-gray">{{ q.question_type }}</span>
                    <span class="hint" style="font-size: 11px">{{ difficultyLabel(q.difficulty) }}</span>
                    <span v-if="q.knowledge.length" class="hint" style="font-size: 11px"
                      >· {{ q.knowledge.slice(0, 2).join(' / ') }}</span
                    >
                    <span class="hint" style="font-size: 11px">· {{ paperOf(q)?.title }}</span>
                  </div>
                </div>
                <div class="row-actions">
                  <button class="btn btn-ghost btn-icon" title="上移" :disabled="index === 0" @click="move(index, -1)">
                    <ChevronUp :size="14" />
                  </button>
                  <button
                    class="btn btn-ghost btn-icon"
                    title="下移"
                    :disabled="index === selectedQuestions.length - 1"
                    @click="move(index, 1)"
                  >
                    <ChevronDown :size="14" />
                  </button>
                  <button class="btn btn-ghost btn-icon" title="移出" @click="removeQuestion(q.id)">
                    <X :size="14" />
                  </button>
                </div>
              </div>
            </div>
          </template>
        </div>
      </div>

      <aside class="export-side">
        <div class="export-side-body">
          <div class="side-group">
            <div class="section-title">导出格式</div>
            <div class="format-grid">
              <button
                v-for="item in formats"
                :key="item.key"
                class="format-card"
                :class="{ active: format === item.key }"
                @click="format = item.key"
              >
                <div class="format-icon"><component :is="item.icon" :size="18" /></div>
                <div class="format-title">{{ item.label }}</div>
                <span v-if="format === item.key" class="format-check"><Check :size="11" /></span>
              </button>
            </div>
            <div class="hint format-desc">{{ currentFormat?.desc }}</div>
          </div>

          <div class="side-group">
            <div class="section-title">试卷信息</div>
            <div class="field">
              <label class="label">试卷标题</label>
              <input v-model="options.title" class="input" placeholder="导出文件中的标题" @input="titleEdited = true" />
            </div>
            <div class="field">
              <label class="label">副标题 / 说明</label>
              <input
                v-model="options.subtitle"
                class="input"
                placeholder="例如：初三物理 · 第一轮复习"
                @input="subtitleEdited = true"
              />
            </div>
            <div class="field">
              <label class="label">文件名</label>
              <input v-model="options.fileName" class="input" placeholder="默认与标题一致" />
            </div>
          </div>

          <div class="side-group">
            <div class="section-title">版式</div>
            <div class="switch-row">
              <div>
                包含参考答案
                <div class="hint" style="margin-top: 2px">
                  {{ format === 'zip' ? '答案写入题目清单' : '答案显示在每题下方' }}
                </div>
              </div>
              <button class="switch" :class="{ on: options.showAnswer }" @click="toggleAnswers()" />
            </div>
            <div class="switch-row">
              <div>
                每题独立一页
                <div class="hint" style="margin-top: 2px">否则多题连排</div>
              </div>
              <button
                class="switch"
                :class="{ on: options.onePerPage }"
                @click="options.onePerPage = !options.onePerPage"
              />
            </div>
            <div class="switch-row">
              <div>
                新加题目编号
                <div class="hint" style="margin-top: 2px">题目无编号可勾选</div>
              </div>
              <button
                class="switch"
                :class="{ on: options.showNumber }"
                @click="options.showNumber = !options.showNumber"
              />
            </div>

            <div class="row-2" style="margin-top: 12px">
              <div class="field">
                <label class="label">纸张</label>
                <select v-model="options.pageSize" class="select">
                  <option value="a4">A4</option>
                  <option value="letter">Letter</option>
                </select>
              </div>
              <div class="field">
                <label class="label">页边距 · {{ options.margin }} mm</label>
                <input
                  v-model.number="options.margin"
                  type="range"
                  min="8"
                  max="30"
                  step="2"
                  style="width: 100%; accent-color: var(--accent)"
                />
              </div>
            </div>

            <div class="field">
              <label class="label"
                >{{ format === 'zip' ? '题目图片宽度' : '题目内容宽度' }} ·
                {{ Math.round(options.scale * 100) }}%</label
              >
              <input
                v-model.number="options.scale"
                type="range"
                min="0.6"
                max="1"
                step="0.05"
                style="width: 100%; accent-color: var(--accent)"
              />
            </div>
          </div>
        </div>

        <div class="export-side-foot">
          <button
            class="btn btn-primary btn-lg"
            style="width: 100%"
            :disabled="!selectedQuestions.length || exporting"
            @click="doExport"
          >
            <Loader2 v-if="exporting" :size="16" class="spin" />
            <Download v-else :size="16" />
            {{ exporting ? '正在导出…' : `导出 ${selectedQuestions.length} 道题` }}
          </button>
          <div v-if="exporting" class="hint" style="text-align: center; margin-top: 8px">{{ exportingLabel }}</div>

          <div v-if="format !== 'zip' && missingContentQuestions.length" class="export-warning">
            <AlertTriangle :size="13" /> {{ missingContentQuestions.length }} 道题未生成题目文档。
          </div>

          <div v-if="!fontAvailable" class="export-warning">
            <AlertTriangle :size="13" /> 未检测到宋体，版式可能与预览不同。
          </div>

          <div v-if="selectedQuestions.length > 100" class="export-warning">
            <AlertTriangle :size="13" /> 题目超过 100 道，导出可能较慢。
          </div>

          <div class="hint" style="margin-top: 10px; line-height: 1.7">
            PDF 与题目文档同一套版式（文字不可选中）；ZIP 导出题目原图。
          </div>
        </div>
      </aside>
    </div>
  </AppModal>

  <AppModal v-if="preflightOpen" title="导出前检查" :width="720" :z-index="1070" @close="preflightOpen = false">
    <template #description>
      已选 {{ selectedQuestions.length }} 道题。缺少题目文档的题可在下方生成，或跳过继续导出。
    </template>

    <div v-if="!fontAvailable" class="export-warning">
      <AlertTriangle :size="13" /> 未检测到宋体，版式可能与预览不同。
    </div>

    <section v-if="contentRequired" class="preflight-section">
      <div class="preflight-head">
        <div>
          <strong>题目文档</strong>
          <span class="hint" style="margin-left: 6px">
            {{ missingContentQuestions.length ? `${missingContentQuestions.length} 道未生成` : '全部已生成' }}
          </span>
        </div>
        <button
          v-if="missingContentQuestions.length"
          class="btn btn-sm"
          :disabled="contentBusy"
          @click="generateAllContent"
        >
          <Loader2 v-if="contentGeneratingAll" :size="12" class="spin" />
          <Sparkles v-else :size="12" /> 全部生成
        </button>
      </div>

      <div v-if="!missingContentQuestions.length" class="content-missing-empty">
        <Check :size="18" /> 所有题目文档已生成，可以继续导出。
      </div>

      <div v-else class="missing-list">
        <div v-for="q in missingContentQuestions" :key="q.id" class="missing-row">
          <div class="missing-head">
            <button
              class="missing-thumb"
              title="查看题目图片"
              @click="missingPreviewId = missingPreviewId === q.id ? null : q.id"
            >
              <QuestionThumb :question="q" />
            </button>
            <div style="flex: 1; min-width: 0">
              <div class="missing-text">{{ q.text || '（暂无题干文字，建议先在题库生成题目文档）' }}</div>
              <div class="hint" style="font-size: 11px">{{ q.question_type }} · {{ paperOf(q)?.title }}</div>
              <div v-if="contentErrors[q.id]" class="content-missing-error">{{ contentErrors[q.id] }}</div>
            </div>
            <button class="btn btn-sm" :disabled="contentBusy || !q.image_key" @click="generateContent(q)">
              <Loader2 v-if="contentBusyId === q.id" :size="12" class="spin" />
              <Sparkles v-else :size="12" /> {{ contentErrors[q.id] ? '重试' : 'AI 生成' }}
            </button>
          </div>
          <QuestionThumb v-if="missingPreviewId === q.id" class="missing-preview" :question="q" />
        </div>
      </div>
    </section>

    <section v-if="options.showAnswer" class="preflight-section">
      <div class="preflight-head">
        <div>
          <strong>参考答案</strong>
          <span class="hint" style="margin-left: 6px">
            {{ missingQuestions.length ? `${missingQuestions.length} 道为空，导出时会跳过` : '全部已填写' }}
          </span>
        </div>
      </div>

      <div v-if="!missingQuestions.length" class="content-missing-empty">
        <Check :size="18" /> 所有题目都有参考答案。
      </div>

      <div v-else class="missing-list">
        <div v-for="q in missingQuestions" :key="q.id" class="missing-row">
          <div class="missing-head">
            <button
              class="missing-thumb"
              title="查看题目图片"
              @click="missingPreviewId = missingPreviewId === q.id ? null : q.id"
            >
              <QuestionThumb :question="q" />
            </button>
            <div style="flex: 1; min-width: 0">
              <div class="missing-text">{{ q.text || '（暂无题干文字）' }}</div>
              <div class="hint" style="font-size: 11px">{{ q.question_type }} · {{ paperOf(q)?.title }}</div>
            </div>
            <button class="btn btn-sm" @click="goToQuestion(q)"><ArrowRight :size="12" /> 去查看</button>
          </div>
          <QuestionThumb v-if="missingPreviewId === q.id" class="missing-preview" :question="q" />
        </div>
      </div>
    </section>

    <template #actions>
      <button class="btn" @click="preflightOpen = false">取消</button>
      <button class="btn btn-primary" :disabled="contentBusy" @click="exportWithAvailableContent">
        {{
          contentRequired && missingContentQuestions.length
            ? `跳过 ${missingContentQuestions.length} 道并导出`
            : `继续导出（${selectedQuestions.length} 题）`
        }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.export-dialog {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 18px;
  height: min(76vh, 700px);
}
.export-side {
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding-left: 18px;
  border-left: 1px solid var(--border);
}
.export-side-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding-right: 4px;
}
.export-side-foot {
  flex-shrink: 0;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.side-group + .side-group {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px dashed var(--border);
}
.side-group .section-title {
  margin-bottom: 10px;
}
.export-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.export-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  background: #fff;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
.library-panel {
  border-bottom: 1px solid var(--border);
  background: #fbfcff;
  padding: 12px 16px;
  max-height: 260px;
  overflow: auto;
}
.library-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
}
.library-item {
  display: flex;
  align-items: center;
  gap: 9px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 6px 9px;
}
.library-item img {
  width: 40px;
  height: 44px;
  object-fit: contain;
  object-position: center;
  border-radius: 4px;
  border: 1px solid var(--border);
  flex-shrink: 0;
}
.library-text {
  font-size: 12px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.selected-area {
  flex: 1;
  overflow: auto;
  padding: 14px 18px 28px;
  display: flex;
  flex-direction: column;
}
.selected-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  padding: 0 2px;
}
.selected-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.selected-row {
  display: flex;
  align-items: center;
  gap: 8px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px;
  transition:
    box-shadow 0.15s,
    border 0.15s,
    opacity 0.15s;
}
.selected-row:hover {
  border-color: #c9cdf5;
  box-shadow: 0 3px 12px rgba(22, 28, 45, 0.06);
}
.selected-row.dragging {
  opacity: 0.45;
}
.drag-handle {
  color: #b9c0cf;
  cursor: grab;
  display: grid;
  place-items: center;
  padding: 2px;
}
.order-badge {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--accent-dark);
  font-size: 11.5px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.thumb {
  width: 48px;
  height: 54px;
  border-radius: 5px;
  overflow: hidden;
  background: #f5f6fb;
  border: 1px solid var(--border);
  flex-shrink: 0;
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center;
}
.row-text {
  font-size: 12.5px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 4px;
  flex-wrap: wrap;
}
.row-actions {
  display: flex;
  gap: 0;
  opacity: 0.5;
  transition: opacity 0.15s;
}
.selected-row:hover .row-actions {
  opacity: 1;
}
.format-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.format-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  text-align: center;
  border: 1px solid var(--border);
  background: #fff;
  border-radius: 10px;
  padding: 12px 6px 10px;
  transition: all 0.15s;
}
.format-card:hover {
  border-color: #c9cdf5;
  background: #fafbff;
}
.format-card.active {
  border-color: #8b84f2;
  background: #f6f5ff;
  box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.1);
}
.format-icon {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: #f1f3fa;
  color: #5a6478;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.format-card.active .format-icon {
  background: #e6e4ff;
  color: #4f46e5;
}
.format-title {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.3;
}
.format-desc {
  margin-top: 8px;
  line-height: 1.6;
}
.format-check {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.export-warning {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding: 8px 10px;
  background: var(--warning-soft);
  border: 1px solid #f2dfba;
  border-radius: 8px;
  font-size: 11.5px;
  color: #92400e;
}
.search-box {
  position: relative;
}
.spin {
  animation: spin 0.8s linear infinite;
}
.missing-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 56vh;
  overflow: auto;
  padding-right: 2px;
}
.missing-row {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px;
  background: #fff;
}
.missing-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 8px;
}
.missing-thumb {
  width: 48px;
  height: 54px;
  border-radius: 5px;
  overflow: hidden;
  background: #f5f6fb;
  border: 1px solid var(--border);
  flex-shrink: 0;
  padding: 0;
  cursor: zoom-in;
}
.missing-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center;
}
.missing-text {
  font-size: 12.5px;
  color: var(--text);
  line-height: 1.6;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.missing-preview {
  display: block;
  width: 100%;
  max-height: 320px;
  object-fit: contain;
  margin-bottom: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #f8f9fc;
}
.content-missing-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px;
  border: 1px solid #bbf7d0;
  border-radius: 10px;
  background: #ecfdf5;
  color: #166534;
  font-size: 12.5px;
}
.content-missing-error {
  margin-top: 4px;
  color: #b91c1c;
  font-size: 11px;
  line-height: 1.5;
  word-break: break-word;
}
.preflight-section {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--border);
}
.preflight-section:first-of-type {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}
.preflight-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}
.preflight-head strong {
  font-size: 13px;
}
</style>
