<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileDown,
  Loader2,
  MoveDiagonal2,
  Plus,
  RotateCcw,
  Trash2,
  X
} from 'lucide-vue-next'
import { save } from '@tauri-apps/plugin-dialog'
import AppModal from '../AppModal.vue'
import { toast } from '../../composables/toast'
import { updatePaper } from '../../store'
import { usePaperRegionStore } from '../../stores/paperRegions'
import { blobToBase64 } from '../../utils/base64'
import { exportWriteFile } from '../../utils/storage'
import { getPaperSource, type PaperSource } from '../../utils/source'
import { exportPaperWholePdf, paperPdfFileName } from '../../utils/paperWholePdf'
import {
  MAX_REGION_FONT_SIZE,
  MIN_REGION_BBOX_H,
  MIN_REGION_BBOX_W,
  MIN_REGION_FONT_SIZE,
  PAPER_REGION_ALIGNS,
  PAPER_REGION_FONTS,
  PAPER_REGION_MODES,
  applyRegionOverrides,
  createRegionDraft,
  isPaperRegionEditable,
  normalizeRegionOverride
} from '../../utils/paperRegions'
import type { Paper, PaperRegionOverride } from '../../types'

const props = defineProps<{ paper: Paper }>()
const emit = defineEmits<{ (event: 'close'): void; (event: 'saved'): void }>()

const regionStore = usePaperRegionStore()

const loading = ref(true)
const loadError = ref('')
const editable = computed(() => isPaperRegionEditable(props.paper))
const surfaceRef = ref<HTMLElement | null>(null)
const previewCanvas = ref<HTMLCanvasElement | null>(null)
const textareaRef = ref<HTMLTextAreaElement | null>(null)

let baseCanvas: HTMLCanvasElement | null = null
let documentSource: PaperSource | null = null
let renderToken = 0
let idCounter = 0

const pageCount = ref(1)
const viewPage = ref(1)
const pageLoading = ref(false)
const busy = ref<'' | 'save' | 'export'>('')
const status = ref('')
const hadSaved = ref(false)
const syncPaperTitle = ref(false)

/** 弹窗内的工作副本：所有增删改先落在草稿里，点保存/导出才写入配置 */
const draftList = ref<PaperRegionOverride[]>([])
const selectedId = ref<string | null>(null)
/** 框选新区域模式：开启后在预览图上拖出矩形即新增一条区域 */
const drawing = ref(false)
const draftRect = ref<[number, number, number, number] | null>(null)

const selectedIndex = computed(() => draftList.value.findIndex((region) => region.id === selectedId.value))
const selected = computed<PaperRegionOverride | null>(() =>
  selectedIndex.value >= 0 ? draftList.value[selectedIndex.value] : null
)
const boxesOnPage = computed(() =>
  draftList.value.map((region, index) => ({ region, index })).filter((entry) => entry.region.page === viewPage.value)
)

function fmtFont(size: number): string {
  return String(Math.round(size * 1000) / 10)
}

function regionSummary(region: PaperRegionOverride): string {
  if (region.mode === 'blank') return '仅擦除（涂白）'
  const firstLine = region.text.trim().split('\n')[0] ?? ''
  if (!firstLine) return '未填写文字'
  return firstLine.length > 12 ? `${firstLine.slice(0, 12)}…` : firstLine
}

/* ------------------------------------------------------------------ */
/* 预览渲染：原页 + 草稿里本页全部区域（即最终效果）                      */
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
  const list = draftList.value.filter((region) => region.page === viewPage.value)
  applyRegionOverrides(canvas, list, viewPage.value)
}

watch(draftList, () => scheduleRedraw(), { deep: true })

async function init(): Promise<void> {
  if (!editable.value) {
    loading.value = false
    loadError.value = 'Word 试卷不支持修改原卷区域，仅支持 PDF 与扫描件试卷。'
    return
  }
  try {
    await regionStore.load()
    const saved = regionStore.get(props.paper.id)
    hadSaved.value = saved.length > 0
    draftList.value = saved.map((region) => ({
      ...region,
      bbox: [...region.bbox] as [number, number, number, number]
    }))
    const source = await getPaperSource(props.paper.id)
    documentSource = source
    pageCount.value = Math.max(1, source.pageCount)
    if (draftList.value.length) {
      draftList.value = draftList.value.map((region) => ({
        ...region,
        page: Math.min(Math.max(1, region.page), pageCount.value)
      }))
      selectedId.value = draftList.value[0].id
      viewPage.value = draftList.value[0].page
    } else {
      viewPage.value = 1
    }
    baseCanvas = await source.renderPage(viewPage.value, 1200)
    loading.value = false
    await nextTick()
    redraw()
  } catch (error) {
    loading.value = false
    loadError.value = (error as Error).message || '无法加载原卷'
  }
}

/* ------------------------------------------------------------------ */
/* 整卷翻页                                                            */
/* ------------------------------------------------------------------ */

/** 翻页只换预览页，不动区域本身所在页 */
async function goToPage(next: number): Promise<void> {
  const target = Math.min(pageCount.value, Math.max(1, next))
  if (target === viewPage.value || !documentSource || busy.value) return
  cancelDrawing()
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

/* ------------------------------------------------------------------ */
/* 选中区域、新增/删除区域                                              */
/* ------------------------------------------------------------------ */

function startDrawing(): void {
  if (busy.value || pageLoading.value) return
  drawing.value = true
}

function cancelDrawing(): void {
  drawing.value = false
  draftRect.value = null
  drag = null
}

function nextRegionId(): string {
  do {
    idCounter += 1
  } while (draftList.value.some((region) => region.id === `region-${Date.now().toString(36)}-${idCounter}`))
  return `region-${Date.now().toString(36)}-${idCounter}`
}

function selectRegion(id: string): void {
  const region = draftList.value.find((item) => item.id === id)
  if (!region) return
  selectedId.value = id
  if (drawing.value) cancelDrawing()
  if (region.page !== viewPage.value) void goToPage(region.page)
}

function deleteSelected(): void {
  const index = selectedIndex.value
  if (index < 0) return
  draftList.value.splice(index, 1)
  const next = draftList.value[Math.min(index, draftList.value.length - 1)]
  if (next) selectRegion(next.id)
  else selectedId.value = null
}

watch(selectedId, (id) => {
  const region = draftList.value.find((item) => item.id === id)
  syncPaperTitle.value =
    !!region && region.id === 'title' && region.mode === 'replace' && region.text.trim() === props.paper.title.trim()
})

/* ------------------------------------------------------------------ */
/* 区域框：框选新区域、拖动移动、右下角缩放                              */
/* ------------------------------------------------------------------ */

type DragKind = 'move' | 'resize' | 'draw'

interface DragState {
  kind: DragKind
  startX: number
  startY: number
  regionId: string
  origin: [number, number, number, number]
}

let drag: DragState | null = null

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

  if (drag.kind === 'draw') {
    draftRect.value = [
      Math.min(drag.startX, point.x),
      Math.min(drag.startY, point.y),
      Math.abs(point.x - drag.startX),
      Math.abs(point.y - drag.startY)
    ]
    return
  }

  const region = draftList.value.find((item) => item.id === drag?.regionId)
  if (!region) return
  if (drag.kind === 'move') {
    region.bbox = [round3(limit(ox + dx, 0, 1 - ow)), round3(limit(oy + dy, 0, 1 - oh)), round3(ow), round3(oh)]
    return
  }
  region.bbox = [
    round3(ox),
    round3(oy),
    round3(limit(ow + dx, MIN_REGION_BBOX_W, 1 - ox)),
    round3(limit(oh + dy, MIN_REGION_BBOX_H, 1 - oy))
  ]
}

function onDragEnd(): void {
  const current = drag
  drag = null
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', onDragEnd)
  window.removeEventListener('pointercancel', onDragEnd)
  if (!current) return

  if (current.kind === 'draw') {
    const rect = draftRect.value
    draftRect.value = null
    if (!rect || rect[2] < MIN_REGION_BBOX_W || rect[3] < MIN_REGION_BBOX_H) {
      if (rect) toast('区域太小，请拖大一些重新框选', 'warning', 2000)
      return
    }
    const region = createRegionDraft(
      [round3(rect[0]), round3(rect[1]), round3(rect[2]), round3(rect[3])],
      viewPage.value,
      nextRegionId()
    )
    draftList.value.push(region)
    selectedId.value = region.id
    drawing.value = false
    void nextTick(() => textareaRef.value?.focus())
  }
}

function startDrag(kind: DragKind, regionId: string, event: PointerEvent): void {
  if (busy.value || loading.value || pageLoading.value || event.button !== 0) return
  if (kind === 'draw' && !drawing.value) return
  const point = pointAt(event)
  if (!point) return
  const region = draftList.value.find((item) => item.id === regionId)
  if (kind !== 'draw' && !region) return
  // 直接按住未选中的框拖动时，先选中它再移动
  if (kind !== 'draw' && regionId !== selectedId.value) selectedId.value = regionId
  drag = {
    kind,
    startX: point.x,
    startY: point.y,
    regionId,
    origin: region ? ([...region.bbox] as [number, number, number, number]) : [0, 0, 0, 0]
  }
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', onDragEnd)
  window.addEventListener('pointercancel', onDragEnd)
  event.preventDefault()
}

function onSurfacePointerDown(event: PointerEvent): void {
  if (!drawing.value) return
  startDrag('draw', '', event)
}

function boxStyle(bbox: [number, number, number, number]): Record<string, string> {
  return {
    left: `${bbox[0] * 100}%`,
    top: `${bbox[1] * 100}%`,
    width: `${bbox[2] * 100}%`,
    height: `${bbox[3] * 100}%`
  }
}

/* ------------------------------------------------------------------ */
/* 保存、恢复原卷与整卷 PDF 导出                                         */
/* ------------------------------------------------------------------ */

/** 校验并归一化全部草稿；有不合法项时选中它并给出提示 */
function validateDraft(): PaperRegionOverride[] | null {
  const normalized: PaperRegionOverride[] = []
  for (const region of draftList.value) {
    const item = normalizeRegionOverride(region)
    if (!item) {
      selectedId.value = region.id
      if (region.page !== viewPage.value) void goToPage(region.page)
      toast(`第 ${region.page} 页的区域还没有填写新文字`, 'warning', 3200)
      void nextTick(() => textareaRef.value?.focus())
      return null
    }
    normalized.push(item)
  }
  return normalized
}

async function persistDraft(): Promise<PaperRegionOverride[] | null> {
  const normalized = validateDraft()
  if (!normalized) return null
  const targetId = selectedId.value
  const saved = await regionStore.savePaper(props.paper.id, normalized)
  draftList.value = saved.map((region) => ({
    ...region,
    bbox: [...region.bbox] as [number, number, number, number]
  }))
  hadSaved.value = saved.length > 0
  const target = saved.find((region) => region.id === targetId)
  if (
    syncPaperTitle.value &&
    target &&
    target.mode === 'replace' &&
    target.text.trim() &&
    props.paper.title.trim() !== target.text.trim()
  ) {
    await updatePaper(props.paper.id, { title: target.text })
  }
  return saved
}

async function onSave(): Promise<void> {
  if (busy.value) return
  busy.value = 'save'
  try {
    const saved = await persistDraft()
    if (!saved) return
    toast(saved.length ? '区域修改已保存' : '已恢复原卷内容', 'success', 2400)
    emit('saved')
    emit('close')
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error', 4600)
  } finally {
    busy.value = ''
  }
}

async function onRemoveAll(): Promise<void> {
  if (busy.value) return
  busy.value = 'save'
  try {
    await regionStore.removePaper(props.paper.id)
    hadSaved.value = false
    draftList.value = []
    selectedId.value = null
    cancelDrawing()
    toast('已恢复原卷内容', 'success', 2400)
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
  status.value = '正在保存区域配置…'
  let persisted = false
  let notified = false
  const notifySaved = (): void => {
    if (persisted && !notified) {
      notified = true
      emit('saved')
    }
  }
  try {
    const saved = await persistDraft()
    if (!saved) return
    persisted = true
    status.value = '请选择保存位置…'
    const path = await save({
      defaultPath: paperPdfFileName(props.paper),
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

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'PageUp' || event.key === 'PageDown') {
    const target = event.target as HTMLElement | null
    if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)) return
    event.preventDefault()
    void goToPage(viewPage.value + (event.key === 'PageDown' ? 1 : -1))
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  void init()
})

onBeforeUnmount(() => {
  renderToken++
  window.removeEventListener('keydown', onKeyDown)
  if (rafId) cancelAnimationFrame(rafId)
  if (drag) onDragEnd()
})
</script>

<template>
  <AppModal title="修改任意区域" :width="1100" @close="emit('close')">
    <template #description>
      <template v-if="editable">
        适用于 PDF /
        扫描件：在任意页框选任意区域，先用白底覆盖原内容，再写入新文字（或仅擦除）；其余页面与内容保持原样，可导出改好的整卷
        PDF。
      </template>
      <template v-else>Word 试卷不支持修改原卷区域。</template>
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
          <span class="title-preview-tip">
            {{
              drawing
                ? `在第 ${viewPage} 页的预览图上拖出要修改的区域`
                : '可翻页查看整卷；拖动蓝框移动选中区域，拖右下角圆点缩放'
            }}
          </span>
        </div>

        <div
          ref="surfaceRef"
          class="title-surface"
          :class="{ 'is-drawing': drawing }"
          @pointerdown="onSurfacePointerDown"
        >
          <canvas ref="previewCanvas" class="title-canvas" />
          <div
            v-for="entry in boxesOnPage"
            :key="entry.region.id"
            class="region-box"
            :class="{
              selected: entry.region.id === selectedId,
              blank: entry.region.mode === 'blank'
            }"
            :style="boxStyle(entry.region.bbox)"
            @pointerdown.stop="startDrag('move', entry.region.id, $event)"
            @click.stop="selectRegion(entry.region.id)"
          >
            <span class="region-box-label">
              区域 {{ entry.index + 1 }}<template v-if="entry.region.mode === 'blank'"> · 擦除</template>
            </span>
            <button
              v-if="entry.region.id === selectedId"
              type="button"
              class="region-box-handle"
              title="拖动调整区域大小"
              @pointerdown.stop="startDrag('resize', entry.region.id, $event)"
              @click.stop
            >
              <MoveDiagonal2 :size="11" />
            </button>
          </div>
          <div v-if="draftRect" class="region-box selected draft" :style="boxStyle(draftRect)">
            <span class="region-box-label">新区域</span>
          </div>
          <div v-if="pageLoading" class="page-mask"><Loader2 :size="18" class="spin" /></div>
        </div>
      </div>

      <div class="title-form-pane">
        <div class="region-list-head">
          <span class="label">区域列表（{{ draftList.length }}）</span>
          <button
            type="button"
            class="btn btn-sm"
            :class="{ 'btn-primary': !draftList.length && !drawing }"
            :disabled="!!busy || pageLoading"
            @click="drawing ? cancelDrawing() : startDrawing()"
          >
            <Plus v-if="!drawing" :size="12" />
            <X v-else :size="12" />
            {{ drawing ? '取消框选' : '框选新区域' }}
          </button>
        </div>

        <div v-if="!draftList.length" class="region-empty">
          {{ drawing ? '请在上方预览图上拖出要修改的区域' : '还没有区域：点「框选新区域」后在预览图上拖出矩形' }}
        </div>
        <div v-else class="region-list">
          <button
            v-for="(region, index) in draftList"
            :key="region.id"
            type="button"
            class="region-item"
            :class="{ active: region.id === selectedId }"
            @click="selectRegion(region.id)"
          >
            <span class="region-item-index">{{ index + 1 }}</span>
            <span class="region-item-body">
              <span class="region-item-title">{{ regionSummary(region) }}</span>
              <span class="region-item-meta">
                第 {{ region.page }} 页 · {{ region.mode === 'blank' ? '仅擦除' : `${fmtFont(region.fontSize)}% 字号` }}
              </span>
            </span>
          </button>
        </div>

        <template v-if="selected">
          <div class="field">
            <span class="label">修改方式</span>
            <div class="title-segment">
              <button
                v-for="item in PAPER_REGION_MODES"
                :key="item.value"
                type="button"
                :class="{ active: selected.mode === item.value }"
                :title="item.hint"
                @click="selected.mode = item.value"
              >
                {{ item.label }}
              </button>
            </div>
          </div>

          <div v-if="selected.mode === 'replace'" class="field">
            <label class="label">新文字</label>
            <textarea
              ref="textareaRef"
              v-model="selected.text"
              class="input title-textarea"
              rows="2"
              spellcheck="false"
              placeholder="输入替换后的文字（可换行）"
            />
          </div>
          <div v-else class="title-note">仅擦除：只用白底盖住该区域，不写新文字。</div>

          <template v-if="selected.mode === 'replace'">
            <div class="field">
              <span class="label">字体</span>
              <div class="title-segment">
                <button
                  v-for="font in PAPER_REGION_FONTS"
                  :key="font.value"
                  type="button"
                  :class="{ active: selected.fontFamily === font.value }"
                  :style="{ fontFamily: font.stack }"
                  @click="selected.fontFamily = font.value"
                >
                  {{ font.label }}
                </button>
              </div>
            </div>

            <div class="field">
              <label class="label">
                字号
                <span class="title-value">{{ fmtFont(selected.fontSize) }}% 页高</span>
              </label>
              <input
                v-model.number="selected.fontSize"
                class="title-range"
                type="range"
                :min="MIN_REGION_FONT_SIZE"
                :max="MAX_REGION_FONT_SIZE"
                step="0.002"
              />
            </div>

            <div class="field">
              <span class="label">对齐</span>
              <div class="title-segment">
                <button
                  v-for="align in PAPER_REGION_ALIGNS"
                  :key="align.value"
                  type="button"
                  :class="{ active: selected.align === align.value }"
                  @click="selected.align = align.value"
                >
                  {{ align.label }}
                </button>
              </div>
            </div>

            <label class="title-check"> <input v-model="selected.bold" type="checkbox" /> 加粗 </label>
            <label class="title-check">
              <input v-model="syncPaperTitle" type="checkbox" />
              同时把试卷名称改为该段文字（当前：{{ props.paper.title }}）
            </label>
          </template>

          <div class="title-actions-row">
            <button type="button" class="btn btn-sm" :disabled="!!busy" @click="deleteSelected">
              <Trash2 :size="12" /> 删除该区域
            </button>
          </div>
        </template>

        <div class="title-note">
          区域按列表顺序叠加：先用白底覆盖原内容再写字；文字过长会自动换行并缩小字号以放进区域。保存后，页面预览、切题和整卷
          PDF 都会按当前配置显示。
        </div>
      </div>
    </div>

    <template #actions>
      <span v-if="status" class="title-status"> <Loader2 v-if="busy" :size="12" class="spin" /> {{ status }} </span>
      <button
        v-if="hadSaved && !loading && !loadError"
        class="btn btn-sm"
        :disabled="!!busy"
        title="移除本卷全部区域替换，恢复原卷"
        @click="onRemoveAll"
      >
        <RotateCcw :size="12" /> 恢复原卷
      </button>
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
  grid-template-columns: minmax(0, 1fr) 330px;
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
  min-height: 28px;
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
.title-preview-tip {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-3);
  padding-left: 4px;
}
.title-surface {
  position: relative;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  background: #f1f4f9;
  user-select: none;
}
.title-surface.is-drawing {
  cursor: crosshair;
}
.title-surface.is-drawing .region-box {
  pointer-events: none;
}
.title-canvas {
  display: block;
  width: 100%;
  height: auto;
}
.region-box {
  position: absolute;
  box-sizing: border-box;
  border: 1.5px dashed #2563eb;
  background: rgba(37, 99, 235, 0.08);
  cursor: move;
  touch-action: none;
}
.region-box.blank {
  border-color: #64748b;
  background: rgba(100, 116, 139, 0.1);
}
.region-box.selected {
  border-style: solid;
  border-color: #2563eb;
  background: rgba(37, 99, 235, 0.12);
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.18);
}
.region-box.selected.blank {
  border-color: #475569;
  background: rgba(100, 116, 139, 0.16);
  box-shadow: 0 0 0 2px rgba(100, 116, 139, 0.2);
}
.region-box.draft {
  pointer-events: none;
}
.region-box-label {
  position: absolute;
  top: 2px;
  left: 2px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #2563eb;
  color: #fff;
  font-size: 10.5px;
  line-height: 1.5;
  white-space: nowrap;
  pointer-events: none;
}
.region-box.blank .region-box-label {
  background: #64748b;
}
.region-box-handle {
  position: absolute;
  right: -8px;
  bottom: -8px;
  display: grid;
  place-items: center;
  width: 17px;
  height: 17px;
  padding: 0;
  border: 2px solid #fff;
  border-radius: 50%;
  background: #2563eb;
  color: #fff;
  cursor: nwse-resize;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.35);
}
.page-mask {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(255, 255, 255, 0.7);
  color: var(--accent);
}
.title-form-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.region-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.region-empty {
  padding: 12px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  background: #f8fafc;
  color: var(--text-3);
  font-size: 12px;
  line-height: 1.6;
}
.region-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 150px;
  overflow: auto;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #f8fafc;
}
.region-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.region-item:hover {
  background: #fff;
}
.region-item.active {
  border-color: #a5b4fc;
  background: #eef2ff;
}
.region-item-index {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #e2e8f0;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 600;
}
.region-item.active .region-item-index {
  background: #2563eb;
  color: #fff;
}
.region-item-body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.region-item-title {
  overflow: hidden;
  color: var(--text-1);
  font-size: 12.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.region-item-meta {
  color: var(--text-3);
  font-size: 11px;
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
@media (max-width: 960px) {
  .title-layout {
    grid-template-columns: 1fr;
  }
}
</style>
