<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, Loader2 } from 'lucide-vue-next'
import AppModal from './AppModal.vue'
import { toast } from '../composables/toast'

/**
 * 图形/图片块：题目里的图形节点与答案里的图片块共用同一套展示与调整（缩放、对齐、上间距、裁剪范围）。
 * 有 src 时直接显示裁好的图；只有原图 + bbox 时按坐标从原图裁剪显示（答案图片块即这种）。
 */
const props = withDefaults(
  defineProps<{
    src?: string
    sourceImage?: string
    bbox?: [number, number, number, number] | null
    width?: number
    align?: 'left' | 'center' | 'right'
    /** 横向位置：0 贴左、1 贴右；缺省时按 align 显示 */
    offsetX?: number
    gapBefore?: number
    editable?: boolean
    unresolved?: boolean
    label?: string
    /** 裁剪后是否需要生成新的图片数据（题目图形存 src，答案图片块只存 bbox） */
    cropToDataUrl?: boolean
    /** 能否在正文里向上/向下挪一行 */
    canMoveUp?: boolean
    canMoveDown?: boolean
    /** 与别的图片排在同一行：横向位置交给行内排布，不再用左右外边距 */
    inRow?: boolean
    /** 同行时由父级算好的横向平移量（px） */
    rowShift?: number
    /** 同行时本图最多能往右挪多少（px）：到相邻图片为止，不会重叠 */
    rowMax?: number
    /** 同行空余总宽（px）：offsetX 的换算基准 */
    rowSpan?: number
  }>(),
  {
    src: '',
    sourceImage: '',
    bbox: null,
    width: 1,
    align: 'center',
    offsetX: undefined,
    gapBefore: 1,
    editable: false,
    unresolved: false,
    label: '图形',
    cropToDataUrl: false,
    canMoveUp: false,
    canMoveDown: false,
    inRow: false,
    rowShift: 0,
    rowMax: 0,
    rowSpan: 0
  }
)

const emit = defineEmits<{
  (event: 'update:width', value: number): void
  (event: 'update:offsetX', value: number): void
  (event: 'crop', payload: { bbox: [number, number, number, number]; src: string }): void
  (event: 'move', direction: -1 | 1): void
  (event: 'remove'): void
}>()

const root = ref<HTMLElement | null>(null)
/** 原图宽高比：按坐标裁剪显示时，容器比例要按像素算，否则图形会被拉伸 */
const sourceRatio = ref(0)

watch(
  () => props.sourceImage,
  (src) => {
    sourceRatio.value = 0
    if (!src) return
    const image = new Image()
    image.onload = () => {
      if (props.sourceImage === src) sourceRatio.value = image.naturalWidth / image.naturalHeight || 0
    }
    image.src = src
  },
  { immediate: true }
)

const safeWidth = computed(() => Math.max(0.1, Math.min(1, Number(props.width) || 1)))
const safeGap = computed(() => {
  const value = Number(props.gapBefore ?? 1)
  return Number.isFinite(value) ? Math.max(0, Math.min(3, value)) : 1
})
const hasImage = computed(() => !!props.src || (!!props.sourceImage && !!props.bbox))

/** 横向位置：优先用拖动出来的 offsetX，旧数据按 align 折算 */
const offset = computed(() => {
  const value = Number(props.offsetX)
  if (props.offsetX !== undefined && props.offsetX !== null && Number.isFinite(value)) {
    return Math.max(0, Math.min(1, value))
  }
  return props.align === 'left' ? 0 : props.align === 'right' ? 1 : 0.5
})

/** 操作条跟着图片走，贴边时不被容器裁掉 */
const barSide = computed(() => (offset.value < 0.34 ? 'left' : offset.value > 0.66 ? 'right' : 'center'))

/* ---------- 同行排布：位置由父级统一计算（rowShift），本组件只负责平移与拖动 ---------- */
/** 父级算好的横向平移量（px）：已保证不与相邻图片重叠、不越出行容器 */
const rowShift = computed(() => (props.inRow ? Number(props.rowShift) || 0 : 0))

const figureStyle = computed(() => ({
  // 同行排布时由父级 flex 负责横向排布；扣掉自己该摊的间距份额，保证总宽不超出容器、不会被 flex 压缩
  width: props.inRow ? `calc(${safeWidth.value * 100}% - var(--row-gap-share, 0px))` : `${safeWidth.value * 100}%`,
  marginTop: `${safeGap.value * 0.9}em`,
  marginBottom: '0',
  // 左间距按「两侧空余宽度」的比例换算，百分比相对的是容器宽度
  marginLeft: props.inRow ? '0' : `${offset.value * (1 - safeWidth.value) * 100}%`,
  marginRight: '0',
  // 同行时用 transform 平移：只挪自己，不改变布局，旁边的图不会被挤动
  transform: props.inRow ? `translateX(${rowShift.value}px)` : undefined
}))

/** 只有原图 + bbox 时，用背景图按归一化坐标裁剪显示 */
const cropStyle = computed(() => {
  if (props.src || !props.sourceImage || !props.bbox) return undefined
  const [x, y, w, h] = props.bbox
  const safeW = Math.min(1, Math.max(0.01, w))
  const safeH = Math.min(1, Math.max(0.01, h))
  const percent = (start: number, size: number) => (size >= 1 ? 0 : (Math.min(start, 1 - size) / (1 - size)) * 100)
  const ratio = sourceRatio.value || 4 / 3
  return {
    aspectRatio: `${safeW * ratio} / ${safeH}`,
    backgroundImage: `url("${props.sourceImage}")`,
    backgroundSize: `${100 / safeW}% ${100 / safeH}%`,
    backgroundPosition: `${percent(x, safeW)}% ${percent(y, safeH)}%`,
    backgroundRepeat: 'no-repeat'
  }
})

/* ---------- 宽度拖拽 ---------- */
type ResizeMode = 'w' | 'e' | 'se'
let resizing: { startX: number; startWidth: number; mode: ResizeMode; containerWidth: number } | null = null

function containerWidth(): number {
  return root.value?.parentElement?.clientWidth || root.value?.clientWidth || 1
}

function startResize(event: PointerEvent, mode: ResizeMode) {
  if (!props.editable) return
  resizing = { startX: event.clientX, startWidth: safeWidth.value, mode, containerWidth: containerWidth() }
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', stopResize)
}

function onResizeMove(event: PointerEvent) {
  if (!resizing) return
  const delta = (event.clientX - resizing.startX) / resizing.containerWidth
  const next = resizing.mode === 'w' ? resizing.startWidth - delta : resizing.startWidth + delta
  const clamped = Math.max(0.1, Math.min(1, Math.round(next * 100) / 100))
  if (clamped !== safeWidth.value) emit('update:width', clamped)
}

function stopResize() {
  resizing = null
  document.body.style.userSelect = ''
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', stopResize)
}

/* ---------- 横向拖动：按住图片左右移动 ---------- */
const dragging = ref(false)
let drag: { startX: number; startOffset: number; startShift: number; freeWidth: number } | null = null

function startDrag(event: PointerEvent) {
  if (!props.editable || event.button !== 0 || !hasImage.value) return
  if (props.inRow) {
    // 同行：可挪范围由父级给出（到相邻图片为止，不会重叠）
    const span = Number(props.rowSpan) || 0
    if (span <= 1 || Number(props.rowMax) <= 1) return
    drag = { startX: event.clientX, startOffset: offset.value, startShift: rowShift.value, freeWidth: span }
  } else {
    const free = containerWidth() * (1 - safeWidth.value)
    if (free <= 1) return
    drag = { startX: event.clientX, startOffset: offset.value, startShift: 0, freeWidth: free }
  }
  dragging.value = true
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', stopDrag)
}

function onDragMove(event: PointerEvent) {
  if (!drag) return
  const delta = event.clientX - drag.startX
  if (props.inRow) {
    const span = Math.max(1, Number(props.rowSpan) || 1)
    const max = Math.max(0, Number(props.rowMax) || 0)
    const desired = Math.max(0, Math.min(max, drag.startShift + delta))
    const next = Math.round((desired / span) * 1000) / 1000
    if (next !== props.offsetX) emit('update:offsetX', next)
    return
  }
  const next = drag.startOffset + delta / drag.freeWidth
  const clamped = Math.max(0, Math.min(1, Math.round(next * 1000) / 1000))
  if (clamped !== offset.value) emit('update:offsetX', clamped)
}

function stopDrag() {
  if (!drag) return
  drag = null
  dragging.value = false
  document.body.style.userSelect = ''
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', stopDrag)
}

/* ---------- 裁剪范围 ---------- */
const cropping = ref(false)
const cropBusy = ref(false)
const cropImageRef = ref<HTMLImageElement | null>(null)
const crop = reactive({ x: 0, y: 0, w: 1, h: 1 })

const cropBoxStyle = computed(() => ({
  left: `${crop.x * 100}%`,
  top: `${crop.y * 100}%`,
  width: `${crop.w * 100}%`,
  height: `${crop.h * 100}%`
}))

function openCrop() {
  if (!props.sourceImage) return
  const bbox = props.bbox
  if (Array.isArray(bbox) && bbox.length >= 4) {
    const [x, y, w, h] = bbox.slice(0, 4).map((value) => Number(value))
    if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) {
      crop.x = Math.max(0, Math.min(0.95, x))
      crop.y = Math.max(0, Math.min(0.95, y))
      crop.w = Math.max(0.05, Math.min(1 - crop.x, w))
      crop.h = Math.max(0.05, Math.min(1 - crop.y, h))
      cropping.value = true
      return
    }
  }
  crop.x = 0
  crop.y = 0
  crop.w = 1
  crop.h = 1
  cropping.value = true
}

function closeCrop() {
  if (cropBusy.value) return
  cropping.value = false
  stopCropDrag()
}

type CropMode = 'move' | 'nw' | 'ne' | 'sw' | 'se'
let cropDrag: {
  mode: CropMode
  startX: number
  startY: number
  rect: DOMRect
  start: { x: number; y: number; w: number; h: number }
} | null = null

function startCropDrag(event: PointerEvent, mode: CropMode) {
  const image = cropImageRef.value
  if (!image || cropBusy.value) return
  cropDrag = {
    mode,
    startX: event.clientX,
    startY: event.clientY,
    rect: image.getBoundingClientRect(),
    start: { ...crop }
  }
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', onCropMove)
  window.addEventListener('pointerup', stopCropDrag)
}

function onCropMove(event: PointerEvent) {
  if (!cropDrag) return
  const { rect, start, mode } = cropDrag
  const dx = (event.clientX - cropDrag.startX) / Math.max(1, rect.width)
  const dy = (event.clientY - cropDrag.startY) / Math.max(1, rect.height)
  const min = 0.05
  if (mode === 'move') {
    crop.x = Math.max(0, Math.min(1 - start.w, start.x + dx))
    crop.y = Math.max(0, Math.min(1 - start.h, start.y + dy))
    return
  }
  let left = start.x
  let top = start.y
  let right = start.x + start.w
  let bottom = start.y + start.h
  if (mode === 'nw' || mode === 'sw') left = Math.min(right - min, Math.max(0, start.x + dx))
  if (mode === 'ne' || mode === 'se') right = Math.max(left + min, Math.min(1, start.x + start.w + dx))
  if (mode === 'nw' || mode === 'ne') top = Math.min(bottom - min, Math.max(0, start.y + dy))
  if (mode === 'sw' || mode === 'se') bottom = Math.max(top + min, Math.min(1, start.y + start.h + dy))
  crop.x = left
  crop.y = top
  crop.w = right - left
  crop.h = bottom - top
}

function stopCropDrag() {
  cropDrag = null
  document.body.style.userSelect = ''
  window.removeEventListener('pointermove', onCropMove)
  window.removeEventListener('pointerup', stopCropDrag)
}

async function applyCrop() {
  const image = cropImageRef.value
  if (!image || cropBusy.value) return
  cropBusy.value = true
  try {
    let src = ''
    if (props.cropToDataUrl) {
      const sx = Math.max(0, Math.round(crop.x * image.naturalWidth))
      const sy = Math.max(0, Math.round(crop.y * image.naturalHeight))
      const sw = Math.max(8, Math.round(crop.w * image.naturalWidth))
      const sh = Math.max(8, Math.round(crop.h * image.naturalHeight))
      const scale = Math.min(1, 1400 / sw)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(sw * scale))
      canvas.height = Math.max(1, Math.round(sh * scale))
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
      src = canvas.toDataURL('image/jpeg', 0.92)
    }
    emit('crop', { bbox: [crop.x, crop.y, crop.w, crop.h], src })
    cropping.value = false
    toast('图形范围已更新', 'success', 2200)
  } catch {
    toast('裁剪失败，请重试', 'error')
  } finally {
    cropBusy.value = false
  }
}

onBeforeUnmount(() => {
  stopResize()
  stopDrag()
  stopCropDrag()
})
</script>

<template>
  <div
    ref="root"
    class="figure-block"
    :class="{ 'is-missing': !hasImage, 'is-editable': props.editable, 'is-dragging': dragging }"
    :style="figureStyle"
  >
    <div
      class="figure-frame"
      :title="props.editable ? '按住图片左右拖动可调整横向位置' : undefined"
      @pointerdown="startDrag"
    >
      <img v-if="props.src" :src="props.src" alt="图形" draggable="false" />
      <div v-else-if="cropStyle" class="figure-crop-view" :style="cropStyle" />
      <div v-else class="figure-missing">
        <div class="figure-missing-title">图形区域未定位</div>
        <div class="figure-missing-desc">可在「查看原图」中查看，或重新识别</div>
      </div>
      <template v-if="props.editable">
        <span class="figure-handle is-w" title="拖动调整宽度" @pointerdown.prevent.stop="startResize($event, 'w')" />
        <span class="figure-handle is-e" title="拖动调整宽度" @pointerdown.prevent.stop="startResize($event, 'e')" />
        <span class="figure-handle is-se" title="拖动调整宽度" @pointerdown.prevent.stop="startResize($event, 'se')" />
      </template>
    </div>

    <div v-if="props.editable" class="figure-bar" :class="`is-${barSide}`">
      <span class="figure-tag"
        >{{ props.unresolved ? '待确认图形' : props.label }} · {{ Math.round(safeWidth * 100) }}%</span
      >
      <div class="figure-tools">
        <div v-if="props.canMoveUp || props.canMoveDown" class="figure-move">
          <button
            type="button"
            title="上移一行"
            :disabled="!props.canMoveUp"
            @mousedown.prevent
            @click="emit('move', -1)"
          >
            <ArrowUp :size="13" />
          </button>
          <button
            type="button"
            title="下移一行"
            :disabled="!props.canMoveDown"
            @mousedown.prevent
            @click="emit('move', 1)"
          >
            <ArrowDown :size="13" />
          </button>
        </div>
        <button v-if="props.sourceImage" type="button" class="figure-crop" @mousedown.prevent @click="openCrop">
          调整范围
        </button>
        <button type="button" class="figure-remove" @mousedown.prevent @click="emit('remove')">删除</button>
      </div>
    </div>

    <AppModal v-if="cropping" title="调整图形范围" :width="860" :z-index="1060" @close="closeCrop">
      <template #description>拖动裁剪框移动位置，拖四角调整大小，框选要显示的图形区域。</template>
      <div class="crop-wrap">
        <div class="crop-stage">
          <img ref="cropImageRef" :src="props.sourceImage" alt="原图" draggable="false" />
          <div class="crop-box" :style="cropBoxStyle" @pointerdown.prevent.stop="startCropDrag($event, 'move')">
            <span class="crop-handle is-nw" @pointerdown.prevent.stop="startCropDrag($event, 'nw')" />
            <span class="crop-handle is-ne" @pointerdown.prevent.stop="startCropDrag($event, 'ne')" />
            <span class="crop-handle is-sw" @pointerdown.prevent.stop="startCropDrag($event, 'sw')" />
            <span class="crop-handle is-se" @pointerdown.prevent.stop="startCropDrag($event, 'se')" />
          </div>
        </div>
      </div>
      <template #actions>
        <button class="btn" @click="closeCrop">取消</button>
        <button class="btn btn-primary" :disabled="cropBusy" @click="applyCrop">
          <Loader2 v-if="cropBusy" :size="14" class="spin" /> 应用裁剪
        </button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.figure-block {
  display: block;
  position: relative;
  box-sizing: border-box;
  margin: 6px 0;
  padding: 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: #fff;
  transition: border-color 0.15s;
}
.figure-block.is-editable:hover,
.figure-block:focus-within {
  border-color: var(--border);
  /* 同行平移后可能压在相邻图片上：悬停/操作时浮到上层 */
  z-index: 3;
}
.figure-block.is-dragging {
  z-index: 4;
}
.figure-frame {
  position: relative;
}
.figure-block.is-editable .figure-frame {
  cursor: grab;
  touch-action: none;
}
.figure-block.is-dragging .figure-frame {
  cursor: grabbing;
}
.figure-block img {
  display: block;
  width: 100%;
  height: auto;
  max-width: 100%;
  margin: 0 auto;
}
.figure-crop-view {
  width: 100%;
  background-color: #fff;
}
.figure-block.is-missing {
  border-style: dashed;
  border-color: var(--border);
}
.figure-missing {
  display: grid;
  gap: 3px;
  place-items: center;
  padding: 16px 8px;
  color: var(--text-3);
}
.figure-missing-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}
.figure-missing-desc {
  font-size: 11px;
}
.figure-handle {
  position: absolute;
  width: 10px;
  height: 10px;
  border: 1px solid #fff;
  border-radius: 3px;
  background: #6d5ce7;
  box-shadow: 0 0 0 1px rgba(109, 92, 231, 0.35);
  opacity: 0;
  transition: opacity 0.15s;
  z-index: 2;
}
.figure-block:hover .figure-handle {
  opacity: 1;
}
.figure-handle.is-w {
  top: 50%;
  left: 0;
  transform: translate(-50%, -50%);
  cursor: ew-resize;
}
.figure-handle.is-e {
  top: 50%;
  right: 0;
  transform: translate(50%, -50%);
  cursor: ew-resize;
}
.figure-handle.is-se {
  right: 0;
  bottom: 0;
  transform: translate(50%, 50%);
  cursor: nwse-resize;
}
.figure-bar {
  position: absolute;
  top: calc(100% + 8px);
  left: 50%;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 8px;
  width: max-content;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.12);
  white-space: nowrap;
  transform: translateX(-50%);
  visibility: hidden;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.figure-bar.is-left {
  left: 0;
  transform: none;
}
.figure-bar.is-right {
  right: 0;
  left: auto;
  transform: none;
}
.figure-bar::before {
  content: '';
  position: absolute;
  top: -10px;
  right: 0;
  left: 0;
  height: 10px;
}
.figure-block:hover .figure-bar,
.figure-block:focus-within .figure-bar {
  visibility: visible;
  opacity: 1;
}
.figure-tag {
  font-size: 11px;
  color: var(--text-3);
}
.figure-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.figure-move {
  display: inline-flex;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.figure-move button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 22px;
  padding: 0;
  border: 0;
  border-right: 1px solid var(--border);
  background: #fff;
  color: var(--text-2);
  cursor: pointer;
}
.figure-move button:last-child {
  border-right: 0;
}
.figure-move button:hover:not(:disabled) {
  background: #f4f5fa;
}
.figure-move button:disabled {
  color: #c7ccd8;
  cursor: not-allowed;
}
.figure-crop {
  height: 24px;
  padding: 0 8px;
  border: 1px solid #d7d5fb;
  border-radius: 6px;
  background: #f5f3ff;
  color: #5145cd;
  font-size: 11.5px;
  cursor: pointer;
}
.figure-crop:hover {
  background: #ede9fe;
}
.figure-remove {
  border: 0;
  background: transparent;
  color: #dc2626;
  font-size: 11px;
  cursor: pointer;
  padding: 2px 4px;
}
.crop-wrap {
  text-align: center;
}
.crop-stage {
  position: relative;
  display: inline-block;
  width: fit-content;
  max-width: 100%;
  line-height: 0;
}
.crop-stage img {
  display: block;
  max-width: 100%;
  max-height: 62vh;
  width: auto;
  height: auto;
}
.crop-box {
  position: absolute;
  box-sizing: border-box;
  border: 2px solid #6d5ce7;
  background: rgba(109, 92, 231, 0.12);
  cursor: move;
}
.crop-handle {
  position: absolute;
  width: 10px;
  height: 10px;
  border: 1px solid #fff;
  border-radius: 2px;
  background: #6d5ce7;
}
.crop-handle.is-nw {
  top: -6px;
  left: -6px;
  cursor: nwse-resize;
}
.crop-handle.is-ne {
  top: -6px;
  right: -6px;
  cursor: nesw-resize;
}
.crop-handle.is-sw {
  bottom: -6px;
  left: -6px;
  cursor: nesw-resize;
}
.crop-handle.is-se {
  right: -6px;
  bottom: -6px;
  cursor: nwse-resize;
}
.spin {
  animation: figure-spin 0.8s linear infinite;
}
@keyframes figure-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
