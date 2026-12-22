<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Check, ChevronLeft, ChevronRight, FileDown, Loader2, MoveDiagonal2, RotateCcw } from 'lucide-vue-next'
import { save } from '@tauri-apps/plugin-dialog'
import AppModal from '../AppModal.vue'
import { toast } from '../../composables/toast'
import { updatePaper } from '../../store'
import { usePaperTitleStore } from '../../stores/paperTitle'
import { blobToBase64 } from '../../utils/base64'
import { exportWriteFile } from '../../utils/storage'
import { getPaperSource, type PaperSource } from '../../utils/source'
import { exportPaperWholePdf, paperPdfFileName } from '../../utils/paperWholePdf'
import {
  DEFAULT_TITLE_BBOX,
  DEFAULT_TITLE_FONT_SIZE,
  MIN_TITLE_BBOX_H,
  MIN_TITLE_BBOX_W,
  PAPER_TITLE_ALIGN_OPTIONS,
  PAPER_TITLE_FONTS,
  applyTitleOverride,
  isPaperTitleEditable,
  normalizeTitleOverride
} from '../../utils/paperTitle'
import type { Paper, PaperTitleAlign, PaperTitleFontFamily, PaperTitleOverride } from '../../types'

const props = defineProps<{ paper: Paper }>()
const emit = defineEmits<{ (event: 'close'): void; (event: 'saved'): void }>()

const titleStore = usePaperTitleStore()

const loading = ref(true)
const loadError = ref('')
const editable = computed(() => isPaperTitleEditable(props.paper))
const surfaceRef = ref<HTMLElement | null>(null)
const previewCanvas = ref<HTMLCanvasElement | null>(null)
let baseCanvas: HTMLCanvasElement | null = null
let documentSource: PaperSource | null = null
const pageCount = ref(1)
const viewPage = ref(1)
const pageLoading = ref(false)
let renderToken = 0
const existing = ref<PaperTitleOverride | null>(null)
const busy = ref<'' | 'save' | 'export'>('')
const status = ref('')
const syncPaperTitle = ref(true)

const form = reactive({
  text: '',
  page: 1,
  bbox: [...DEFAULT_TITLE_BBOX] as [number, number, number, number],
  fontFamily: 'serif' as PaperTitleFontFamily,
  fontSize: DEFAULT_TITLE_FONT_SIZE,
  bold: true,
  align: 'center' as PaperTitleAlign
})

/* ------------------------------------------------------------------ */
/* 首屏预览与标题绘制                                                  */
/* ------------------------------------------------------------------ */

let rafId = 0

function scheduleRedraw(): void {
  if (rafId) return
  rafId = requestAnimationFrame(() => {
    rafId = 0
    redraw()
  })
}

function redraw(): void {
  const canvas = previewCanvas.value
  if (!canvas || !baseCanvas) return
  if (canvas.width !== baseCanvas.width) canvas.width = baseCanvas.width
  if (canvas.height !== baseCanvas.height) canvas.height = baseCanvas.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(baseCanvas, 0, 0)
  const override = normalizeTitleOverride({
    ...form,
    text: form.text.trim(),
    bbox: form.bbox
  })
  // 只在「标题替换目标页」上叠加预览；翻到其它页时显示原卷本来的样子
  if (override && viewPage.value === form.page) applyTitleOverride(canvas, override, viewPage.value)
}

async function init(): Promise<void> {
  if (!editable.value) {
    loading.value = false
    loadError.value = 'Word 试卷不支持修改原卷大标题，仅支持 PDF 与扫描件试卷。'
    return
  }
  try {
    await titleStore.load()
    const saved = titleStore.get(props.paper.id) ?? null
    existing.value = saved
    const source = await getPaperSource(props.paper.id)
    documentSource = source
    pageCount.value = Math.max(1, source.pageCount)
    if (saved) {
      form.text = saved.text
      form.page = Math.min(Math.max(1, saved.page), pageCount.value)
      form.bbox = [...saved.bbox]
      form.fontFamily = saved.fontFamily
      form.fontSize = saved.fontSize
      form.bold = saved.bold
      form.align = saved.align
      // 试卷名称已被同步成同一标题时默认继续同步；两者不同则默认不动试卷名称
      syncPaperTitle.value = props.paper.title.trim() === saved.text.trim()
    } else {
      form.text = props.paper.title
      form.page = 1
      syncPaperTitle.value = true
    }
    viewPage.value = form.page
    baseCanvas = await source.renderPage(viewPage.value, 1200)
    loading.value = false
    await nextTick()
    redraw()
  } catch (error) {
    loading.value = false
    loadError.value = (error as Error).message || '无法加载原卷'
  }
}

/** 整卷翻页：只改变预览页，不改动标题替换所在页，避免「看一眼就保存」把标题挪走 */
async function goToPage(next: number): Promise<void> {
  const target = Math.min(pageCount.value, Math.max(1, next))
  if (target === viewPage.value || !documentSource || busy.value) return
  viewPage.value = target
  const token = ++renderToken
  pageLoading.value = true
  try {
    const canvas = await documentSource.renderPage(target, 1200)
    if (token !== renderToken) return
    baseCanvas = canvas
    redraw()
  } catch (error) {
    if (token === renderToken) toast('页面加载失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    if (token === renderToken) pageLoading.value = false
  }
}

/** 把当前浏览的这一页设为标题替换目标页 */
function useCurrentPageAsTitle(): void {
  if (viewPage.value === form.page) return
  form.page = viewPage.value
  scheduleRedraw()
}

/* ------------------------------------------------------------------ */
/* 标题区域框选：拖动移动、右下角调整大小、框外重新框选                 */
/* ------------------------------------------------------------------ */

type DragKind = 'move' | 'resize' | 'draw'

interface DragState {
  kind: DragKind
  startX: number
  startY: number
  origin: [number, number, number, number]
}

let drag: DragState | null = null
const draftRect = ref<[number, number, number, number] | null>(null)

function limit(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function pointAt(event: PointerEvent): { x: number; y: number } | null {
  const surface = surfaceRef.value
  if (!surface) return null
  const rect = surface.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return {
    x: limit((event.clientX - rect.left) / rect.width, 0, 1),
    y: limit((event.clientY - rect.top) / rect.height, 0, 1)
  }
}

function onDragMove(event: PointerEvent): void {
  if (!drag) return
  const point = pointAt(event)
  if (!point) return
  const dx = point.x - drag.startX
  const dy = point.y - drag.startY
  const [ox, oy, ow, oh] = drag.origin

  if (drag.kind === 'move') {
    form.bbox = [round3(limit(ox + dx, 0, 1 - ow)), round3(limit(oy + dy, 0, 1 - oh)), round3(ow), round3(oh)]
    return
  }
  if (drag.kind === 'resize') {
    form.bbox = [
      round3(ox),
      round3(oy),
      round3(limit(ow + dx, MIN_TITLE_BBOX_W, 1 - ox)),
      round3(limit(oh + dy, MIN_TITLE_BBOX_H, 1 - oy))
    ]
    return
  }
  draftRect.value = [
    Math.min(drag.startX, point.x),
    Math.min(drag.startY, point.y),
    Math.abs(point.x - drag.startX),
    Math.abs(point.y - drag.startY)
  ]
}

function onDragEnd(): void {
  if (drag?.kind === 'draw') {
    const rect = draftRect.value
    if (rect && rect[2] >= MIN_TITLE_BBOX_W && rect[3] >= MIN_TITLE_BBOX_H) {
      form.bbox = [round3(rect[0]), round3(rect[1]), round3(rect[2]), round3(rect[3])]
    }
    draftRect.value = null
  }
  drag = null
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', onDragEnd)
  window.removeEventListener('pointercancel', onDragEnd)
}

function startDrag(kind: DragKind, event: PointerEvent): void {
  if (busy.value || loading.value || event.button !== 0) return
  const point = pointAt(event)
  if (!point) return
  drag = {
    kind,
    startX: point.x,
    startY: point.y,
    origin: [...form.bbox] as [number, number, number, number]
  }
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', onDragEnd)
  window.addEventListener('pointercancel', onDragEnd)
  event.preventDefault()
}

function onSurfacePointerDown(event: PointerEvent): void {
  startDrag('draw', event)
}

function resetBbox(): void {
  form.bbox = [...DEFAULT_TITLE_BBOX] as [number, number, number, number]
}

const boxStyle = computed(() => {
  const [x, y, w, h] = draftRect.value ?? form.bbox
  return {
    left: `${x * 100}%`,
    top: `${y * 100}%`,
    width: `${w * 100}%`,
    height: `${h * 100}%`
  }
})

watch(
  () => [
    form.text,
    form.fontFamily,
    form.fontSize,
    form.bold,
    form.align,
    form.bbox[0],
    form.bbox[1],
    form.bbox[2],
    form.bbox[3]
  ],
  () => scheduleRedraw()
)

/* ------------------------------------------------------------------ */
/* 保存、移除与整卷 PDF 导出                                           */
/* ------------------------------------------------------------------ */

function collect(): PaperTitleOverride {
  return {
    text: form.text.trim(),
    page: form.page,
    bbox: [...form.bbox] as [number, number, number, number],
    fontFamily: form.fontFamily,
    fontSize: form.fontSize,
    bold: form.bold,
    align: form.align,
    updatedAt: new Date().toISOString()
  }
}

async function persistOverride(): Promise<PaperTitleOverride | null> {
  const normalized = normalizeTitleOverride(collect())
  if (!normalized) {
    toast('请输入大标题内容', 'warning', 2400)
    return null
  }
  const saved = await titleStore.save(props.paper.id, normalized)
  if (syncPaperTitle.value && props.paper.title.trim() !== saved.text) {
    await updatePaper(props.paper.id, { title: saved.text })
  }
  existing.value = saved
  return saved
}

async function onSave(): Promise<void> {
  if (busy.value) return
  busy.value = 'save'
  try {
    const saved = await persistOverride()
    if (!saved) return
    toast('大标题已保存', 'success', 2400)
    emit('saved')
    emit('close')
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error', 4600)
  } finally {
    busy.value = ''
  }
}

async function onRemoveOverride(): Promise<void> {
  if (busy.value) return
  busy.value = 'save'
  try {
    await titleStore.remove(props.paper.id)
    existing.value = null
    toast('已恢复原卷标题', 'success', 2400)
    emit('saved')
    emit('close')
  } catch (error) {
    toast('恢复失败：' + ((error as Error).message || '未知错误'), 'error', 4600)
  } finally {
    busy.value = ''
  }
}

async function onExport(): Promise<void> {
  if (busy.value) return
  busy.value = 'export'
  status.value = '正在保存大标题…'
  let persisted = false
  let notified = false
  const notifySaved = (): void => {
    if (persisted && !notified) {
      notified = true
      emit('saved')
    }
  }
  try {
    const saved = await persistOverride()
    if (!saved) return
    persisted = true
    status.value = '请选择保存位置…'
    const path = await save({
      defaultPath: paperPdfFileName(props.paper, saved),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (!path) {
      notifySaved()
      return
    }
    const result = await exportPaperWholePdf(props.paper, saved, {
      onProgress: (progress) => {
        status.value = `正在渲染第 ${progress.page}/${progress.total} 页…`
      }
    })
    status.value = '正在写入文件…'
    await exportWriteFile(path, await blobToBase64(result.blob))
    toast(`已导出整卷 PDF：${path}`, 'success', 5000)
    if (result.warnings.length) toast(result.warnings.join('；'), 'warning', 5600)
    notifySaved()
    emit('close')
  } catch (error) {
    toast('导出失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
    notifySaved()
  } finally {
    busy.value = ''
    status.value = ''
  }
}

onMounted(() => {
  void init()
})

onBeforeUnmount(() => {
  renderToken++
  if (rafId) cancelAnimationFrame(rafId)
  if (drag) onDragEnd()
})
</script>

<template>
  <AppModal title="修改大标题" :width="1040" @close="emit('close')">
    <template #description>
      <template v-if="editable">
        适用于 PDF /
        扫描件：用白底覆盖原卷大标题并写入新标题，题干、公式与其余页面保持原样；可同时更新试卷名称，并导出改好标题的整卷
        PDF。
      </template>
      <template v-else>Word 试卷不支持修改原卷大标题。</template>
    </template>

    <div v-if="loading" class="title-loading"><Loader2 :size="18" class="spin" /> 正在加载原卷…</div>
    <div v-else-if="loadError" class="title-load-error">{{ loadError }}</div>
    <div v-else class="title-layout">
      <div class="title-preview-pane">
        <div class="title-page-nav">
          <button
            type="button"
            class="btn btn-icon btn-sm"
            title="上一页"
            :disabled="pageLoading || viewPage <= 1"
            @click="goToPage(viewPage - 1)"
          >
            <ChevronLeft :size="14" />
          </button>
          <span class="title-page-indicator">
            <Loader2 v-if="pageLoading" :size="12" class="spin" />
            第 {{ viewPage }} / {{ pageCount }} 页
          </span>
          <button
            type="button"
            class="btn btn-icon btn-sm"
            title="下一页"
            :disabled="pageLoading || viewPage >= pageCount"
            @click="goToPage(viewPage + 1)"
          >
            <ChevronRight :size="14" />
          </button>
          <span v-if="form.page !== viewPage" class="title-page-hint">
            标题在第 {{ form.page }} 页
            <button type="button" class="title-page-action" @click="useCurrentPageAsTitle">改到这一页</button>
          </span>
          <span v-else class="title-page-target">标题替换页</span>
        </div>
        <div class="title-preview-tip">
          可翻页查看整卷；在标题所在页拖动蓝框移动位置，拖动右下角圆点调整大小，在框外拖动可重新框选标题区域。
        </div>
        <div ref="surfaceRef" class="title-surface" @pointerdown="onSurfacePointerDown">
          <canvas ref="previewCanvas" class="title-canvas" />
          <div
            class="title-box"
            :class="{ 'is-drawing': !!draftRect }"
            :style="boxStyle"
            @pointerdown.stop="startDrag('move', $event)"
          >
            <span v-if="!draftRect" class="title-box-label">大标题区域</span>
            <button
              v-if="!draftRect"
              type="button"
              class="title-box-handle"
              title="拖动调整区域大小"
              @pointerdown.stop="startDrag('resize', $event)"
            >
              <MoveDiagonal2 :size="11" />
            </button>
          </div>
        </div>
      </div>

      <div class="title-form-pane">
        <div class="field">
          <label class="label">新大标题</label>
          <textarea
            v-model="form.text"
            class="input title-textarea"
            rows="2"
            spellcheck="false"
            placeholder="输入显示在原卷上的大标题"
          />
        </div>

        <div class="field">
          <span class="label">字体</span>
          <div class="title-segment">
            <button
              v-for="font in PAPER_TITLE_FONTS"
              :key="font.value"
              type="button"
              :class="{ active: form.fontFamily === font.value }"
              :style="{ fontFamily: font.stack }"
              @click="form.fontFamily = font.value"
            >
              {{ font.label }}
            </button>
          </div>
        </div>

        <div class="field">
          <label class="label">
            字号
            <span class="title-value">{{ Math.round(form.fontSize * 1000) / 10 }}% 页高</span>
          </label>
          <input v-model.number="form.fontSize" class="title-range" type="range" min="0.03" max="0.14" step="0.002" />
        </div>

        <div class="field">
          <span class="label">对齐</span>
          <div class="title-segment">
            <button
              v-for="align in PAPER_TITLE_ALIGN_OPTIONS"
              :key="align.value"
              type="button"
              :class="{ active: form.align === align.value }"
              @click="form.align = align.value"
            >
              {{ align.label }}
            </button>
          </div>
        </div>

        <label class="title-check"> <input v-model="form.bold" type="checkbox" /> 加粗 </label>
        <label class="title-check">
          <input v-model="syncPaperTitle" type="checkbox" />
          同时更新试卷名称（当前：{{ props.paper.title }}）
        </label>

        <div class="title-actions-row">
          <button type="button" class="btn btn-sm" :disabled="!!busy" @click="resetBbox">
            <RotateCcw :size="12" /> 恢复默认区域
          </button>
          <button
            v-if="existing"
            type="button"
            class="btn btn-sm"
            :disabled="!!busy"
            title="只移除原卷上的标题替换，不改动试卷名称"
            @click="onRemoveOverride"
          >
            恢复原卷标题
          </button>
        </div>

        <div class="title-note">蓝框内会先用白底覆盖原标题再写新标题；文字过长时自动换行并缩小字号以放进框内。</div>
      </div>
    </div>

    <template #actions>
      <span v-if="status" class="title-status"> <Loader2 v-if="busy" :size="12" class="spin" /> {{ status }} </span>
      <button class="btn" :disabled="!!busy" @click="emit('close')">取消</button>
      <button class="btn" :disabled="!!busy || !editable" @click="onExport">
        <Loader2 v-if="busy === 'export'" :size="13" class="spin" />
        <FileDown v-else :size="13" />
        保存并导出整卷 PDF
      </button>
      <button class="btn btn-primary" :disabled="!!busy || !editable" @click="onSave">
        <Loader2 v-if="busy === 'save'" :size="13" class="spin" />
        <Check v-else :size="13" />
        保存
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.title-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 320px;
  color: var(--text-2);
  font-size: 13px;
}
.title-load-error {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 200px;
  color: var(--text-2);
  font-size: 13px;
  text-align: center;
}
.title-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 18px;
  align-items: start;
}
.title-preview-pane {
  min-width: 0;
}
.title-page-nav {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.title-page-indicator {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 78px;
  font-size: 12px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.title-page-target {
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--accent-dark);
  font-size: 11.5px;
}
.title-page-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-3);
}
.title-page-action {
  padding: 2px 7px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: #fff;
  color: var(--accent);
  font-size: 11.5px;
  cursor: pointer;
}
.title-page-action:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.title-preview-tip {
  margin-bottom: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
}
.title-surface {
  position: relative;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  background: #f1f4f9;
  cursor: crosshair;
  touch-action: none;
  user-select: none;
}
.title-canvas {
  display: block;
  width: 100%;
  height: auto;
}
.title-box {
  position: absolute;
  box-sizing: border-box;
  border: 1.5px dashed #2563eb;
  background: rgba(37, 99, 235, 0.08);
  cursor: move;
}
.title-box.is-drawing {
  background: rgba(37, 99, 235, 0.12);
  pointer-events: none;
}
.title-box-label {
  position: absolute;
  top: 3px;
  left: 3px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #2563eb;
  color: #fff;
  font-size: 10.5px;
  line-height: 1.5;
  white-space: nowrap;
  pointer-events: none;
}
.title-box-handle {
  position: absolute;
  right: -7px;
  bottom: -7px;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 2px solid #fff;
  border-radius: 50%;
  background: #2563eb;
  color: #fff;
  cursor: nwse-resize;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.35);
}
.title-form-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.title-form-pane .field {
  gap: 5px;
}
.title-textarea {
  resize: vertical;
  min-height: 58px;
  line-height: 1.55;
}
.title-value {
  float: right;
  font-weight: 400;
  color: var(--text-3);
  font-size: 11.5px;
}
.title-segment {
  display: flex;
  gap: 4px;
}
.title-segment button {
  flex: 1;
  padding: 5px 0;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: #fff;
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
}
.title-segment button:hover {
  background: #f5f7fb;
}
.title-segment button.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-dark);
  font-weight: 600;
}
.title-range {
  width: 100%;
  margin: 2px 0;
  accent-color: var(--accent);
}
.title-check {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-2);
  cursor: pointer;
}
.title-check input {
  margin-top: 2px;
  accent-color: var(--accent);
}
.title-actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.title-note {
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-3);
}
.title-status {
  margin-right: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-3);
}
@media (max-width: 920px) {
  .title-layout {
    grid-template-columns: 1fr;
  }
}
</style>
