<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  HelpCircle,
  Loader2,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  Type,
  ZoomIn,
  ZoomOut
} from 'lucide-vue-next'
import { canvasToDataUrl, composeDataUrls, cropCanvas } from '../utils/image'
import PaperRegionDialog from '../components/papers/PaperRegionDialog.vue'
import { getPaperSource, type PaperSource } from '../utils/source'
import { applyRegionOverrides, isPaperRegionEditable } from '../utils/paperRegions'
import { usePaperRegionStore } from '../stores/paperRegions'
import { addPendingAnswer, aiRoute, createQuestion, removePendingAnswer, state, ui } from '../store'
import { toast } from '../composables/toast'
import { isTypingTarget } from '../utils/dom'
import { answerTag, questionTag } from '../utils/label'
import { enqueueQuestionRecognition } from '../utils/batchRecognition'
import type { Question, QuestionSummary, Region } from '../types'

const doc = shallowRef<PaperSource | null>(null)
const route = useRoute()
const router = useRouter()
const loading = ref(false)
const loadError = ref('')
const page = ref(1)
const pageCount = ref(0)
const pageImage = ref('')
const rendering = ref(false)
const zoom = ref(1)
const draftBox = ref<Region | null>(null)
const pendingBoxes = ref<Region[]>([])
const generating = ref(false)
const generatingLabel = ref('')
const regionMenuOpen = ref(false)
const baseWidth = ref(780)
const stageRef = ref<HTMLElement>()
const pageWrapRef = ref<HTMLElement>()
const actionBarRef = ref<HTMLElement>()
const spaceHeld = ref(false)
const panning = ref(false)
let dragStart: { x: number; y: number } | null = null
let panStart: { x: number; y: number; left: number; top: number } | null = null
let renderToken = 0
let loadToken = 0
let resizeObserver: ResizeObserver | null = null

const paper = computed(() => state.papers.find((p) => p.id === ui.activePaperId))
const regionStore = usePaperRegionStore()
const regionDialogOpen = ref(false)
const paperRegions = computed(() => (paper.value ? regionStore.get(paper.value.id) : []))
const canEditRegion = computed(() => !!paper.value && isPaperRegionEditable(paper.value))
const paperQuestions = computed(() => state.questions.filter((q) => q.paper_id === ui.activePaperId))
const pageQuestions = computed(() => questionRegionsOnPage())
/** 当前试卷由哪些文件组成；下拉在这些文件之间切换 */
const documents = computed(() => doc.value?.documents ?? [])
const activeDocIndex = computed(() => {
  const list = documents.value
  if (!list.length) return 0
  const index = list.findIndex((item) => page.value < item.firstPage + item.pageCount)
  return index < 0 ? list.length - 1 : index
})
const pendingBoxesOnPage = computed(() =>
  pendingBoxes.value.map((region, index) => ({ region, index })).filter(({ region }) => region.page === page.value)
)
/** 当前试卷下的待处理答案框（跨视图保存在 store 中，序号按该试卷内的答案框顺序） */
const paperPendingAnswers = computed(() =>
  ui.pendingAnswers.filter((item) => item.paperId === ui.activePaperId).map((item, index) => ({ item, index }))
)
/** 一个答案框可由多个区域合并而成，这里把每个区域都摊平成可绘制的框 */
const pendingAnswerBoxes = computed(() =>
  paperPendingAnswers.value.flatMap(({ item, index }) =>
    item.regions.filter((region) => region.page === page.value).map((region) => ({ item, index, region }))
  )
)
/** 「作为答案」可用：框选了至少 1 个新区域，或已有当前试卷的答案框可继续换目标题目 */
const answerPickReady = computed(
  () => pendingBoxes.value.length > 0 || (!pendingBoxes.value.length && paperPendingAnswers.value.length > 0)
)
const displayWidth = computed(() => Math.round(baseWidth.value * zoom.value))

function questionRegionsOnPage(): { question: QuestionSummary; index: number; region: Region }[] {
  const list: { question: QuestionSummary; index: number; region: Region }[] = []
  paperQuestions.value.forEach((question, index) => {
    question.regions.filter((r) => r.page === page.value).forEach((region) => list.push({ question, index, region }))
  })
  return list
}

function nextPage() {
  if (page.value < pageCount.value) {
    page.value += 1
  }
}

function prevPage() {
  if (page.value > 1) {
    page.value -= 1
  }
}

/** 切换到试卷内的第 index 个文件：翻到它的第一页 */
function switchDocument(index: number) {
  const target = documents.value[index]
  if (!target) return
  clearPending()
  page.value = target.firstPage
}

async function renderPreview() {
  const document = doc.value
  if (!document) return
  const token = ++renderToken
  rendering.value = true
  try {
    const canvas = await document.renderPage(page.value, displayWidth.value * 1.5)
    if (token !== renderToken) return
    applyRegionOverrides(canvas, paperRegions.value, page.value)
    pageImage.value = canvasToDataUrl(canvas, 0.94)
  } catch {
    if (token === renderToken) toast('页面预览渲染失败', 'error')
  } finally {
    if (token === renderToken) rendering.value = false
  }
}

async function loadDocument() {
  const token = ++loadToken
  if (!ui.activePaperId) {
    doc.value = null
    pageCount.value = 0
    pageImage.value = ''
    page.value = 1
    loading.value = false
    return
  }
  const paperId = ui.activePaperId
  loading.value = true
  loadError.value = ''
  try {
    const document = await getPaperSource(paperId)
    if (token !== loadToken) return
    await regionStore.load()
    if (token !== loadToken) return
    doc.value = document
    pageCount.value = document.pageCount
    const savedPage = ui.cutPageByPaper[paperId] ?? 1
    page.value = Math.min(Math.max(1, savedPage), document.pageCount)
    draftBox.value = null
    pendingBoxes.value = []
    await renderPreview()
  } catch (error) {
    if (token !== loadToken) return
    doc.value = null
    loadError.value = (error as Error).message || '试卷载入失败'
    toast(loadError.value, 'error')
  } finally {
    if (token === loadToken) loading.value = false
  }
}

function normalizedPoint(event: PointerEvent): { x: number; y: number } {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
  const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
  return { x, y }
}

function onPointerDown(event: PointerEvent) {
  if (spaceHeld.value) return
  if (loading.value || rendering.value || !doc.value) return
  if (event.button !== 0) return
  const point = normalizedPoint(event)
  dragStart = point
  draftBox.value = { page: page.value, x: point.x, y: point.y, w: 0, h: 0 }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onPointerMove(event: PointerEvent) {
  if (!dragStart) return
  const point = normalizedPoint(event)
  draftBox.value = {
    page: page.value,
    x: Math.min(dragStart.x, point.x),
    y: Math.min(dragStart.y, point.y),
    w: Math.abs(point.x - dragStart.x),
    h: Math.abs(point.y - dragStart.y)
  }
}

function onPointerUp(event: PointerEvent) {
  if (!dragStart) return
  dragStart = null
  const box = draftBox.value
  draftBox.value = null
  if (box && (box.w < 0.02 || box.h < 0.012)) {
    toast('框选区域过小，请重新框选', 'warning', 1800)
  } else if (box) {
    pendingBoxes.value.push(box)
  }
  try {
    ;(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId)
  } catch {
    /* ignore */
  }
}

function removePending(index: number) {
  pendingBoxes.value.splice(index, 1)
}

/** 空格 + 左键拖动平移画布 */
function onStagePointerDown(event: PointerEvent) {
  if (!spaceHeld.value || event.button !== 0) return
  const stage = stageRef.value
  if (!stage) return
  panStart = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop }
  panning.value = true
  stage.setPointerCapture(event.pointerId)
  event.preventDefault()
}

function onStagePointerMove(event: PointerEvent) {
  if (!panStart) return
  const stage = stageRef.value
  if (!stage) return
  stage.scrollLeft = panStart.left - (event.clientX - panStart.x)
  stage.scrollTop = panStart.top - (event.clientY - panStart.y)
}

function onStagePointerUp(event: PointerEvent) {
  if (!panStart) return
  panStart = null
  panning.value = false
  const stage = stageRef.value
  if (!stage) return
  try {
    stage.releasePointerCapture(event.pointerId)
  } catch {
    /* ignore */
  }
}

function onKeyDown(event: KeyboardEvent) {
  // Esc：取消当前框选（正在拖的框 + 已框选待处理的区域）
  if (event.key === 'Escape') {
    if (dragStart || draftBox.value || pendingBoxes.value.length || regionMenuOpen.value) {
      dragStart = null
      clearPending()
      event.preventDefault()
    }
    return
  }
  // PgUp / PgDn：翻页
  if (event.key === 'PageUp' || event.key === 'PageDown') {
    if (isTypingTarget(event.target)) return
    event.preventDefault()
    if (event.key === 'PageDown') nextPage()
    else prevPage()
    return
  }
  if (event.code !== 'Space') return
  if (isTypingTarget(event.target)) return
  // 阻止空格滚动页面/触发焦点按钮，改为进入平移模式
  event.preventDefault()
  if (!event.repeat) spaceHeld.value = true
}

/** Ctrl + 滚轮：缩放画布 */
function onStageWheel(event: WheelEvent) {
  if (!event.ctrlKey) return
  event.preventDefault()
  const step = event.deltaY < 0 ? 0.2 : -0.2
  zoom.value = Math.min(2, Math.max(0.6, Math.round((zoom.value + step) * 10) / 10))
}

function onKeyUp(event: KeyboardEvent) {
  if (event.code === 'Space') spaceHeld.value = false
}

function onWindowBlur() {
  spaceHeld.value = false
  panning.value = false
  panStart = null
}

function clearPending() {
  pendingBoxes.value = []
  draftBox.value = null
  regionMenuOpen.value = false
}

/** 区域配置保存/恢复后：页面预览（与后续裁剪）立即按新配置重绘 */
function onRegionsSaved(): void {
  if (doc.value) void renderPreview()
}

/** 重新夹取操作条位置：滚动、换页、缩放、图片解码完成后调用 */
function bumpLayout(): void {
  placeActionBar()
}

/** 操作条的定位样式，由 placeActionBar 写入 */
const actionBarStyle = ref<Record<string, string>>({ left: '0px', top: '0px' })

/**
 * 操作条跟随最近一次框选，但始终夹在画布可视区内。
 * 页面尺寸随载体变化（图片可高可矮），所以按实际像素夹取，不能用页面高度的百分比。
 */
function placeActionBar(): void {
  const stage = stageRef.value
  if (!stage) return
  const bar = actionBarRef.value
  const barW = bar?.offsetWidth ?? 0
  const barH = bar?.offsetHeight ?? 40
  const viewW = stage.clientWidth
  const viewH = stage.clientHeight
  const margin = 12
  const gap = 10

  let leftInView = (viewW - barW) / 2
  let topInView = viewH - barH - margin

  const last = pendingBoxesOnPage.value[pendingBoxesOnPage.value.length - 1]
  const wrap = pageWrapRef.value
  if (last && wrap) {
    const stageRect = stage.getBoundingClientRect()
    const wrapRect = wrap.getBoundingClientRect()
    const originX = wrapRect.left - stageRect.left
    const originY = wrapRect.top - stageRect.top
    const boxTop = originY + last.region.y * wrapRect.height
    const boxBottom = originY + (last.region.y + last.region.h) * wrapRect.height
    const boxCenter = originX + (last.region.x + last.region.w / 2) * wrapRect.width
    const below = boxBottom + gap
    const above = boxTop - gap - barH
    topInView = below + barH <= viewH - margin ? below : above >= margin ? above : viewH - barH - margin
    leftInView = boxCenter - barW / 2
  }

  const left = Math.min(Math.max(margin, leftInView), Math.max(margin, viewW - barW - margin))
  const top = Math.min(Math.max(margin, topInView), Math.max(margin, viewH - barH - margin))
  actionBarStyle.value = {
    left: `${Math.round(left + stage.scrollLeft)}px`,
    top: `${Math.round(top + stage.scrollTop)}px`
  }
}

// 区域增删、换页、缩放等响应式变化后重新夹取；post 保证量到的是更新后的 DOM
watchEffect(placeActionBar, { flush: 'post' })

async function buildImage(regions: Region[]): Promise<string> {
  if (!doc.value) throw new Error('文档未就绪')
  const source = doc.value
  const ordered = [...regions].sort((a, b) => a.page - b.page || a.y - b.y)
  const pageCanvases = new Map<number, HTMLCanvasElement>()
  const parts: string[] = []
  for (const region of ordered) {
    let canvas = pageCanvases.get(region.page)
    if (!canvas) {
      canvas = await source.renderPage(region.page, 1600)
      pageCanvases.set(region.page, canvas)
      applyRegionOverrides(canvas, paperRegions.value, region.page)
    }
    parts.push(canvasToDataUrl(cropCanvas(canvas, region)))
  }
  if (parts.length === 1) return parts[0]
  return await composeDataUrls(parts, 14)
}

async function saveRegions(regions: Region[]): Promise<Question | null> {
  // 生成耗时数秒：入口快照试卷与文档，期间切换试卷也不会把题目挂错卷
  const paperId = ui.activePaperId
  const source = doc.value
  if (!paperId || !source) return null
  const image = await buildImage(regions)
  const text = await source.extractText(regions)
  return await createQuestion({
    paper_id: paperId,
    image,
    regions,
    text,
    question_type: '其他',
    difficulty: 1
  })
}

async function createFromPending() {
  if (!pendingBoxes.value.length || generating.value) return
  if (!aiRoute()) {
    toast('请先在「设置」里添加服务商并填写密钥，再创建题目', 'warning', 5200)
    return
  }
  const subject = paper.value?.subject
  generating.value = true
  generatingLabel.value = '正在生成题目原图…'
  try {
    const created = await saveRegions([...pendingBoxes.value])
    pendingBoxes.value = []
    draftBox.value = null
    regionMenuOpen.value = false
    if (!created) return
    const count = state.questions.filter((q) => q.paper_id === created.paper_id).length
    const label = questionTag(subject, count)
    // 识别走网络，耗时较长：交给后台任务，题库卡片显示「识别中」
    if (enqueueQuestionRecognition(created.id)) {
      toast(`已创建「${label}」，正在后台识别题目文档…`, 'info', 3600)
    } else {
      toast(`已创建「${label}」，但当前有识别任务正在停止，请稍后到题库重新识别`, 'warning', 5200)
    }
  } catch (error) {
    toast('生成题目失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    generating.value = false
    generatingLabel.value = ''
  }
}

function sameRegion(a: Region, b: Region): boolean {
  return (
    a.page === b.page &&
    Math.abs(a.x - b.x) < 1e-4 &&
    Math.abs(a.y - b.y) < 1e-4 &&
    Math.abs(a.w - b.w) < 1e-4 &&
    Math.abs(a.h - b.h) < 1e-4
  )
}

function sameRegions(a: Region[], b: Region[]): boolean {
  return a.length === b.length && a.every((region, index) => sameRegion(region, b[index]))
}

/** 把一个答案框设为当前待处理项；若不在当前页则翻到它所在页 */
function selectPendingAnswer(id: number) {
  const item = ui.pendingAnswers.find((answer) => answer.id === id)
  if (!item) return
  ui.activePendingAnswerId = id
  draftBox.value = null
  const first = item.regions[0]
  if (first && first.page !== page.value) page.value = first.page
}

function dropPendingAnswer(id: number) {
  const item = ui.pendingAnswers.find((answer) => answer.id === id)
  if (!item) return
  const index =
    ui.pendingAnswers.filter((answer) => answer.paperId === item.paperId).findIndex((answer) => answer.id === id) + 1
  const subject = state.papers.find((p) => p.id === item.paperId)?.subject
  removePendingAnswer(id)
  toast(`已移除「${answerTag(subject, index)}」`, 'info', 2200)
}

function pickAnswerTarget() {
  if (!ui.activePaperId) {
    toast('请先选择一份试卷', 'warning')
    return
  }
  const paperId = ui.activePaperId
  if (pendingBoxes.value.length) {
    // 多个框按页码与位置排序后合并成一份答案，与「创建题目」的多区域规则一致
    const regions = [...pendingBoxes.value].sort((a, b) => a.page - b.page || a.y - b.y)
    const existing = ui.pendingAnswers.find((item) => item.paperId === paperId && sameRegions(item.regions, regions))
    if (!existing) addPendingAnswer(paperId, regions)
    else ui.activePendingAnswerId = existing.id
    pendingBoxes.value = []
    draftBox.value = null
    void router.push('/library')
    toast(existing ? '该区域已是待处理答案，已设为当前答案框' : '已暂存答案区域，请在题库中选择目标题目', 'info', 3600)
    return
  }
  // 没有新框选时，带着当前（或该试卷最近一个）答案框回题库更换目标题目
  const current = ui.pendingAnswers.find((item) => item.id === ui.activePendingAnswerId && item.paperId === paperId)
  const fallback = [...ui.pendingAnswers].reverse().find((item) => item.paperId === paperId)
  const target = current ?? fallback
  if (!target) {
    toast('请先在试卷上框选答案区域', 'warning', 3200)
    return
  }
  ui.activePendingAnswerId = target.id
  void router.push('/library')
  toast('请选择要填入答案的题目', 'info', 2600)
}

watch(
  () => ui.activePaperId,
  (id) => {
    draftBox.value = null
    pendingBoxes.value = []
    void loadDocument()
    if (id && route.path.startsWith('/papers/')) void router.replace(`/papers/${id}/cut`)
  }
)

watch(page, (value) => {
  if (ui.activePaperId) ui.cutPageByPaper[ui.activePaperId] = value
})

watch([page, zoom], () => {
  void renderPreview()
})

onMounted(() => {
  // 路由是唯一事实来源：直接进入 /papers/:paperId/cut 时按路由参数选中试卷
  const routePaperId = Number(route.params.paperId)
  if (routePaperId && routePaperId !== ui.activePaperId) ui.activePaperId = routePaperId
  // 记住「已在切题页」：之后从其它页面点回试卷库仍回到这里
  ui.cutViewActive = true
  if (stageRef.value) {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = entry.contentRect.width
        baseWidth.value = Math.max(460, Math.min(880, width - 64))
      }
      bumpLayout()
    })
    resizeObserver.observe(stageRef.value)
  }
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onWindowBlur)
  void loadDocument()
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', onWindowBlur)
  renderToken++
})
</script>

<template>
  <div class="view">
    <div class="cut-main">
      <div class="cut-toolbar">
        <select
          v-if="documents.length > 1"
          :value="activeDocIndex"
          class="select toolbar-paper-select"
          title="切换当前试卷内的文件"
          @change="switchDocument(Number(($event.target as HTMLSelectElement).value))"
        >
          <option v-for="(item, i) in documents" :key="item.name + i" :value="i">
            {{ i + 1 }}. {{ item.name }}（{{ item.pageCount }} 页）
          </option>
        </select>

        <div class="page-nav">
          <button class="btn btn-icon" :disabled="page <= 1" @click="prevPage"><ChevronLeft :size="15" /></button>
          <span class="page-indicator">{{ page }} / {{ pageCount || 1 }}</span>
          <button class="btn btn-icon" :disabled="page >= pageCount" @click="nextPage">
            <ChevronRight :size="15" />
          </button>
        </div>

        <div class="page-nav">
          <button class="btn btn-icon" :disabled="zoom <= 0.6" @click="zoom = Math.max(0.6, zoom - 0.2)">
            <ZoomOut :size="15" />
          </button>
          <span class="page-indicator" style="min-width: 48px">{{ Math.round(zoom * 100) }}%</span>
          <button class="btn btn-icon" :disabled="zoom >= 2" @click="zoom = Math.min(2, zoom + 0.2)">
            <ZoomIn :size="15" />
          </button>
        </div>

        <div class="toolbar-spacer" />

        <button
          v-if="canEditRegion"
          class="btn btn-sm"
          title="修改原卷任意区域并导出整卷 PDF"
          @click="regionDialogOpen = true"
        >
          <Type :size="13" /> 改区域
        </button>

        <button class="btn btn-ghost btn-icon" title="快捷键与操作说明（?）" @click="ui.helpOpen = true">
          <HelpCircle :size="15" />
        </button>
      </div>

      <div
        class="cut-stage"
        ref="stageRef"
        :class="{ 'pan-ready': spaceHeld, panning }"
        @pointerdown="onStagePointerDown"
        @pointermove="onStagePointerMove"
        @pointerup="onStagePointerUp"
        @pointerleave="onStagePointerUp"
        @pointercancel="onStagePointerUp"
        @wheel="onStageWheel"
        @scroll="bumpLayout"
      >
        <div v-if="!ui.activePaperId" class="empty" style="margin: auto">
          <div class="empty-icon"><Scissors :size="24" /></div>
          <div class="empty-title">还没有选择试卷</div>
          <div class="empty-desc">先导入一份 PDF、Word 或图片试卷，再回来进行框选切割。</div>
          <button class="btn btn-primary" style="margin-top: 6px" @click="router.push('/papers')">去导入试卷</button>
        </div>

        <div v-else-if="loadError" class="empty" style="margin: auto">
          <div class="empty-title">无法打开试卷</div>
          <div class="empty-desc">{{ loadError }}</div>
        </div>

        <div v-else-if="loading" class="empty" style="margin: auto">
          <div class="empty-icon"><Loader2 :size="24" class="spin" /></div>
          <div class="empty-title">正在加载试卷…</div>
        </div>

        <div v-else class="page-wrap" ref="pageWrapRef" :style="{ width: displayWidth + 'px' }">
          <img v-if="pageImage" :src="pageImage" alt="试卷页面" draggable="false" @load="bumpLayout" />
          <div v-else class="page-skeleton"><Loader2 :size="22" class="spin" /></div>

          <div
            class="interaction-layer"
            @pointerdown="onPointerDown"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp"
            @pointerleave="onPointerUp"
            @contextmenu.prevent
          >
            <div
              v-for="(item, i) in pageQuestions"
              :key="'box' + item.question.id + '-' + i"
              class="question-box"
              :class="{ active: item.question.id === ui.activeQuestionId }"
              :style="{
                left: item.region.x * 100 + '%',
                top: item.region.y * 100 + '%',
                width: item.region.w * 100 + '%',
                height: item.region.h * 100 + '%'
              }"
            >
              <span class="question-box-label">{{ questionTag(paper?.subject, item.index + 1) }}</span>
            </div>

            <div
              v-for="item in pendingBoxesOnPage"
              :key="'pending' + item.index"
              class="pending-box"
              :style="{
                left: item.region.x * 100 + '%',
                top: item.region.y * 100 + '%',
                width: item.region.w * 100 + '%',
                height: item.region.h * 100 + '%'
              }"
            >
              <span class="pending-label">区域 {{ item.index + 1 }}</span>
            </div>

            <div
              v-for="(entry, i) in pendingAnswerBoxes"
              :key="'answer' + entry.item.id + '-' + i"
              class="answer-box"
              :class="{ active: entry.item.id === ui.activePendingAnswerId }"
              :style="{
                left: entry.region.x * 100 + '%',
                top: entry.region.y * 100 + '%',
                width: entry.region.w * 100 + '%',
                height: entry.region.h * 100 + '%'
              }"
              :title="`${answerTag(paper?.subject, entry.index + 1)} · 点击设为当前答案框`"
              @pointerdown.stop
              @click.stop="selectPendingAnswer(entry.item.id)"
            >
              <span class="answer-box-label">
                {{ answerTag(paper?.subject, entry.index + 1) }}
                <button
                  class="answer-box-remove"
                  title="移除该答案框"
                  @pointerdown.stop
                  @click.stop="dropPendingAnswer(entry.item.id)"
                >
                  ×
                </button>
              </span>
            </div>

            <div
              v-if="draftBox"
              class="pending-box"
              :style="{
                left: draftBox.x * 100 + '%',
                top: draftBox.y * 100 + '%',
                width: draftBox.w * 100 + '%',
                height: draftBox.h * 100 + '%'
              }"
            >
              <span class="pending-label">新框选</span>
            </div>
          </div>

          <div v-if="rendering" class="render-mask"><Loader2 :size="18" class="spin" /></div>
        </div>

        <div v-if="pendingBoxes.length" ref="actionBarRef" class="cut-action-bar" :style="actionBarStyle">
          <div class="cut-region-menu">
            <button
              type="button"
              class="cut-region-toggle"
              :class="{ open: regionMenuOpen }"
              @click="regionMenuOpen = !regionMenuOpen"
            >
              {{ pendingBoxes.length }} 个区域
              <ChevronUp v-if="regionMenuOpen" :size="13" />
              <ChevronDown v-else :size="13" />
            </button>
            <div v-if="regionMenuOpen" class="cut-region-list">
              <div v-for="(box, i) in pendingBoxes" :key="i" class="cut-region-row">
                <span>区域 {{ i + 1 }} · 第 {{ box.page }} 页</span>
                <button type="button" class="cut-region-remove" title="删除该区域" @click="removePending(i)">
                  <Trash2 :size="13" />
                </button>
              </div>
            </div>
          </div>
          <button class="btn btn-primary btn-sm" :disabled="generating" @click="createFromPending">
            <Loader2 v-if="generating" :size="13" class="spin" />
            <Plus v-else :size="13" />
            {{
              generating ? '创建中…' : pendingBoxes.length > 1 ? `创建题目（${pendingBoxes.length} 区域）` : '创建题目'
            }}
          </button>
          <button
            class="btn btn-sm"
            :disabled="generating || !answerPickReady"
            title="把框选区域（可多框合并）识别后填入已有题目"
            @click="pickAnswerTarget"
          >
            <Sparkles :size="13" /> 作为答案
          </button>
          <button class="btn btn-ghost btn-sm" :disabled="generating" @click="clearPending">清空</button>
          <span v-if="generating && generatingLabel" class="cut-action-status">{{ generatingLabel }}</span>
        </div>
      </div>
    </div>

    <PaperRegionDialog
      v-if="regionDialogOpen && paper"
      :paper="paper"
      @close="regionDialogOpen = false"
      @saved="onRegionsSaved"
    />
  </div>
</template>

<style scoped>
.cut-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.cut-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 16px;
  background: #fff;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
/* 下拉框固定 32px 高时必须去掉上下内边距，否则 13px 文字会被裁切 */
.toolbar-paper-select {
  width: 240px;
  height: 32px;
  padding-top: 0;
  padding-bottom: 0;
}
.page-nav {
  display: flex;
  align-items: center;
  gap: 4px;
}
.page-indicator {
  font-size: 12px;
  color: var(--text-2);
  min-width: 54px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.cut-stage {
  position: relative;
  flex: 1;
  overflow: auto;
  background: #e9ecf3;
  display: flex;
  justify-content: center;
  justify-content: safe center;
  align-items: flex-start;
  padding: 24px 28px 40px;
  background-image: radial-gradient(#d6dbe6 1px, transparent 1px);
  background-size: 18px 18px;
}
.cut-stage.pan-ready {
  cursor: grab;
}
.cut-stage.panning {
  cursor: grabbing;
}
.cut-stage.pan-ready .interaction-layer,
.cut-stage.panning .interaction-layer {
  cursor: inherit;
}
.page-wrap {
  position: relative;
  flex: 0 0 auto;
  align-self: flex-start;
  margin: 0 auto;
  background: #fff;
  box-shadow: 0 4px 26px rgba(22, 28, 45, 0.18);
  border-radius: 2px;
  overflow: hidden;
}
.page-wrap img {
  display: block;
  width: 100%;
  height: auto;
  user-select: none;
}
.page-skeleton {
  height: 600px;
  display: grid;
  place-items: center;
  color: var(--text-3);
}
.interaction-layer {
  position: absolute;
  inset: 0;
  cursor: crosshair;
  touch-action: none;
}
.question-box {
  position: absolute;
  border: 1.5px solid rgba(79, 70, 229, 0.45);
  background: rgba(99, 102, 241, 0.05);
  border-radius: 2px;
  pointer-events: none;
  transition: border-color 0.15s;
}
.question-box.active {
  border-color: #4f46e5;
  border-width: 2px;
  background: rgba(99, 102, 241, 0.1);
  box-shadow: 0 0 0 2px rgba(129, 140, 248, 0.35);
}
.question-box-label {
  position: absolute;
  top: -1px;
  left: -1px;
  background: #4f46e5;
  color: #fff;
  font-size: 10px;
  line-height: 15px;
  padding: 0 5px;
  border-radius: 0 0 4px 0;
  white-space: nowrap;
}
.pending-box {
  position: absolute;
  border: 2px dashed #0ea5e9;
  background: rgba(14, 165, 233, 0.12);
  pointer-events: none;
}
.pending-label {
  position: absolute;
  top: -1px;
  right: -1px;
  background: #0ea5e9;
  color: #fff;
  font-size: 10px;
  padding: 0 5px;
  line-height: 15px;
  border-radius: 0 0 0 4px;
}
.answer-box {
  position: absolute;
  border: 2px dashed #f59e0b;
  background: rgba(245, 158, 11, 0.12);
  border-radius: 2px;
  cursor: pointer;
  pointer-events: auto;
  transition:
    border-color 0.15s,
    background 0.15s;
}
.answer-box:hover {
  background: rgba(245, 158, 11, 0.18);
}
.answer-box.active {
  border-color: #d97706;
  border-style: solid;
  background: rgba(245, 158, 11, 0.22);
  box-shadow: 0 0 0 2px rgba(251, 191, 36, 0.35);
}
.answer-box-label {
  position: absolute;
  right: -1px;
  bottom: -1px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 4px;
  background: #f59e0b;
  color: #fff;
  font-size: 10px;
  line-height: 15px;
  border-radius: 0 0 0 4px;
  white-space: nowrap;
}
.answer-box-remove {
  border: 0;
  padding: 0 1px;
  background: transparent;
  color: #fff;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.85;
}
.answer-box-remove:hover {
  opacity: 1;
}
.render-mask {
  position: absolute;
  inset: 0;
  background: rgba(255, 255, 255, 0.7);
  display: grid;
  place-items: center;
  color: var(--accent);
}
.cut-action-bar {
  position: absolute;
  z-index: 6;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.98);
  box-shadow: var(--shadow-lg);
  white-space: nowrap;
}
.cut-action-status {
  padding: 0 4px;
  font-size: 11.5px;
  color: var(--accent);
}
.cut-region-menu {
  position: relative;
}
.cut-region-toggle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fff;
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}
.cut-region-toggle.open {
  border-color: #a5a0f5;
  color: var(--accent);
}
.cut-region-list {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  min-width: 168px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: #fff;
  box-shadow: var(--shadow-lg);
  z-index: 7;
}
.cut-region-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--text-2);
}
.cut-region-row:hover {
  background: #f5f6fb;
}
.cut-region-remove {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}
.cut-region-remove:hover {
  background: #fee2e2;
  color: #dc2626;
}
</style>
