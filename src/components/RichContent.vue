<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import FigureBlock from './FigureBlock.vue'
import { renderMathText } from '../utils/mathText'
import { canMoveFigure, solveRowLayout, type RowLayout } from '../utils/contentDoc'
import type { RichBlock, RichImageBlock } from '../types'

/**
 * 图文内容区：题目区与答案区共用同一套展示与编辑。
 * 展示 = 文字走 renderMathText（与答案区一致），图片走 FigureBlock；
 * 编辑 = 点击进入纯文本编辑（$...$ / $$...$$），图片保留在下方作为附图。
 */
const props = withDefaults(
  defineProps<{
    text: string
    blocks: RichBlock[]
    /** 图片块裁剪用的原图：题目原图 / 答案原图 */
    sourceImage?: string
    /** 裁剪后是否生成新的图片数据（题目图形存 src，答案图片块只存 bbox） */
    cropToDataUrl?: boolean
    editable?: boolean
    placeholder?: string
    figureLabel?: string
    figureCaption?: string
  }>(),
  {
    sourceImage: '',
    cropToDataUrl: false,
    editable: true,
    placeholder: '尚未填写',
    figureLabel: '图形',
    figureCaption: '附图'
  }
)

const emit = defineEmits<{
  (event: 'update:text', value: string): void
  (event: 'update:block', index: number, patch: Partial<RichImageBlock>): void
  (event: 'move:block', index: number, direction: -1 | 1): void
  (event: 'remove:block', index: number): void
}>()

const editing = ref(false)
const box = ref<HTMLTextAreaElement | null>(null)

const hasContent = computed(() => !!props.text.trim() || props.blocks.length > 0)
/** 编辑态下方附图列表：带上在 blocks 里的下标，改动才能写回正确的块 */
const figureEntries = computed(() =>
  props.blocks
    .map((block, index) => ({ block, index }))
    .filter((entry): entry is { block: RichImageBlock; index: number } => entry.block.type === 'image')
)

interface FigureEntry {
  block: RichImageBlock
  index: number
}

interface Segment {
  key: string
  /** 文字行内容；图片行时为 null */
  text: string | null
  figures: FigureEntry[]
}

function widthOf(block: RichImageBlock): number {
  const value = Number(block.width)
  return Number.isFinite(value) ? Math.max(0.1, Math.min(1, value)) : 1
}

/** 按「文字行 / 图片行」分组：标了 sameRow 且宽度放得下的图片与上一张图片排在同一行 */
const segments = computed<Segment[]>(() => {
  const out: Segment[] = []
  props.blocks.forEach((block, index) => {
    if (block.type === 'text') {
      if (block.text) out.push({ key: `t${index}`, text: block.text, figures: [] })
      return
    }
    const prevBlock = index > 0 ? props.blocks[index - 1] : null
    const prev = out[out.length - 1]
    const joinsPrev = !!prevBlock && prevBlock.type === 'image' && block.sameRow === true
    if (joinsPrev && prev && prev.text === null) {
      const total = prev.figures.reduce((sum, entry) => sum + widthOf(entry.block), 0) + widthOf(block)
      if (total <= 1.001) {
        prev.figures.push({ block, index })
        return
      }
    }
    out.push({ key: `f${index}`, text: null, figures: [{ block, index }] })
  })
  return out
})

/** 编辑态的附图列表：同样保留同行分组 */
const figureGroups = computed(() => segments.value.filter((segment) => segment.figures.length > 0))

/** 同行图片之间的间距（px），与 .rich-figure.is-row 的 gap 保持一致 */
const ROW_GAP = 8

/** 同行时每张图各自摊掉一份间距，宽度之和才不会超出容器被 flex 压缩 */
function rowStyle(count: number): Record<string, string> {
  if (count <= 1) return {}
  return { '--row-gap-share': `${((ROW_GAP * (count - 1)) / count).toFixed(2)}px` }
}

/* ---------- 同行排布：统一测量 + 防重叠求解（求解逻辑在 utils/contentDoc） ---------- */
interface RowMetric {
  container: number
  widths: number[]
}

const rowEls = new Map<string, HTMLElement>()
const rowMetrics = ref<Record<string, RowMetric>>({})
let rowObserver: ResizeObserver | null = null

function measureRows() {
  const next: Record<string, RowMetric> = {}
  for (const [key, element] of rowEls) {
    next[key] = {
      container: element.clientWidth,
      widths: Array.from(element.children).map((child) => (child as HTMLElement).offsetWidth)
    }
  }
  rowMetrics.value = next
}

function observeRowElement(element: HTMLElement) {
  rowObserver?.observe(element)
  for (const child of Array.from(element.children)) rowObserver?.observe(child)
}

function setRowRef(key: string, value: unknown) {
  const element = value instanceof HTMLElement ? value : null
  if (element) {
    if (rowEls.get(key) === element) return
    rowEls.set(key, element)
    observeRowElement(element)
    measureRows()
  } else if (rowEls.delete(key)) {
    measureRows()
  }
}

const rowLayouts = computed<Record<string, RowLayout>>(() => {
  const out: Record<string, RowLayout> = {}
  for (const segment of segments.value) {
    if (segment.figures.length < 2) continue
    const metric = rowMetrics.value[segment.key]
    if (!metric || metric.widths.length !== segment.figures.length) continue
    out[segment.key] = solveRowLayout(
      metric.widths,
      segment.figures.map((entry) => Number(entry.block.offsetX)),
      metric.container,
      ROW_GAP
    )
  }
  return out
})

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    rowObserver = new ResizeObserver(() => measureRows())
    for (const element of rowEls.values()) observeRowElement(element)
  }
  measureRows()
})

onBeforeUnmount(() => {
  rowObserver?.disconnect()
  rowObserver = null
})

watch(
  () => props.blocks,
  () => nextTick(measureRows),
  { deep: true }
)

/** 原文照排：题号、小问标号按识别结果原样显示，不统一成「（n）」 */
function blockHtml(text: string): string {
  return renderMathText(text)
}

function grow(element: HTMLTextAreaElement | null) {
  if (!element) return
  element.style.height = 'auto'
  element.style.height = `${element.scrollHeight}px`
}

function startEditing() {
  if (!props.editable || editing.value) return
  editing.value = true
  nextTick(() => {
    grow(box.value)
    box.value?.focus()
  })
}

function onInput(event: Event) {
  const element = event.target as HTMLTextAreaElement
  emit('update:text', element.value)
  grow(element)
}

function onCrop(index: number, payload: { bbox: [number, number, number, number]; src: string }) {
  const patch: Partial<RichImageBlock> = { bbox: payload.bbox }
  if (props.cropToDataUrl && payload.src) {
    patch.src = payload.src
    patch.unresolved = false
  }
  emit('update:block', index, patch)
}

watch(
  () => props.text,
  () => {
    if (editing.value) nextTick(() => grow(box.value))
  }
)
</script>

<template>
  <div class="rich-content">
    <template v-if="!editing">
      <div
        class="rich-view"
        :class="{ 'is-empty': !hasContent, 'is-readonly': !props.editable }"
        :title="props.editable ? '点击可编辑' : undefined"
        @click="startEditing"
      >
        <div v-if="props.blocks.length" class="rich-blocks">
          <template v-for="segment in segments" :key="segment.key">
            <div v-if="segment.text !== null" class="rich-text" v-html="blockHtml(segment.text)" />
            <div
              v-else
              class="rich-figure"
              :class="{ 'is-row': segment.figures.length > 1 }"
              :style="rowStyle(segment.figures.length)"
              :ref="(el) => setRowRef(segment.key, el)"
              @click.stop
            >
              <FigureBlock
                v-for="(entry, position) in segment.figures"
                :key="entry.index"
                :src="entry.block.src || ''"
                :source-image="props.sourceImage"
                :bbox="entry.block.bbox ?? null"
                :width="entry.block.width"
                :align="entry.block.align"
                :offset-x="entry.block.offsetX"
                :gap-before="entry.block.gapBefore ?? 0"
                :in-row="segment.figures.length > 1"
                :row-shift="rowLayouts[segment.key]?.shifts[position] ?? 0"
                :row-max="rowLayouts[segment.key]?.maxes[position] ?? 0"
                :row-span="rowLayouts[segment.key]?.span ?? 0"
                :editable="props.editable"
                :unresolved="!!entry.block.unresolved"
                :label="props.figureLabel"
                :crop-to-data-url="props.cropToDataUrl"
                :can-move-up="canMoveFigure(props.blocks, entry.index, -1)"
                :can-move-down="canMoveFigure(props.blocks, entry.index, 1)"
                @update:width="(value) => emit('update:block', entry.index, { width: value })"
                @update:offset-x="(value) => emit('update:block', entry.index, { offsetX: value })"
                @crop="(payload) => onCrop(entry.index, payload)"
                @move="(direction) => emit('move:block', entry.index, direction)"
                @remove="emit('remove:block', entry.index)"
              />
            </div>
          </template>
        </div>
        <div v-else-if="props.text.trim()" class="rich-text" v-html="blockHtml(props.text)" />
        <span v-else class="rich-placeholder">{{ props.placeholder }}</span>
      </div>
    </template>
    <template v-else>
      <div v-if="figureEntries.length" class="rich-note">
        手动编辑按纯文本保存；{{ figureEntries.length }} 张图会保留在下方作为附图，图片与文字的原始相对位置可能改变。
      </div>
      <textarea
        ref="box"
        class="rich-textarea"
        :value="props.text"
        rows="2"
        spellcheck="false"
        :placeholder="props.placeholder"
        @input="onInput"
        @blur="editing = false"
      />
      <div v-if="figureGroups.length" class="rich-blocks rich-blocks--editing">
        <div class="rich-caption">{{ props.figureCaption }}</div>
        <div
          v-for="group in figureGroups"
          :key="'figure' + group.key"
          class="rich-figure"
          :class="{ 'is-row': group.figures.length > 1 }"
          :style="rowStyle(group.figures.length)"
          :ref="(el) => setRowRef(group.key, el)"
          @mousedown.prevent
        >
          <FigureBlock
            v-for="(entry, position) in group.figures"
            :key="entry.index"
            :src="entry.block.src || ''"
            :source-image="props.sourceImage"
            :bbox="entry.block.bbox ?? null"
            :width="entry.block.width"
            :align="entry.block.align"
            :offset-x="entry.block.offsetX"
            :gap-before="entry.block.gapBefore ?? 0"
            :in-row="group.figures.length > 1"
            :row-shift="rowLayouts[group.key]?.shifts[position] ?? 0"
            :row-max="rowLayouts[group.key]?.maxes[position] ?? 0"
            :row-span="rowLayouts[group.key]?.span ?? 0"
            :editable="props.editable"
            :unresolved="!!entry.block.unresolved"
            :label="props.figureLabel"
            :crop-to-data-url="props.cropToDataUrl"
            @update:width="(value) => emit('update:block', entry.index, { width: value })"
            @update:offset-x="(value) => emit('update:block', entry.index, { offsetX: value })"
            @crop="(payload) => onCrop(entry.index, payload)"
            @remove="emit('remove:block', entry.index)"
          />
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.rich-content {
  width: 100%;
  color: #1a1a1a;
  font-size: inherit;
  line-height: 1.9;
}
.rich-view {
  min-height: 3em;
  padding: 2px 4px;
  border: 1px dashed transparent;
  border-radius: 6px;
  cursor: text;
}
.rich-view:hover {
  border-color: var(--border-strong);
}
.rich-view.is-readonly {
  cursor: default;
}
.rich-view.is-readonly:hover {
  border-color: transparent;
}
.rich-text {
  word-break: break-word;
}
.rich-text :deep(.katex) {
  font-size: 1.05em;
}
.rich-text :deep(.katex-display) {
  margin: 0.35em 0;
  overflow-x: auto;
  overflow-y: hidden;
}
.rich-blocks {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}
.rich-blocks--editing {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
}
.rich-figure {
  width: 100%;
  margin: 4px 0;
}
/* 同一行的图片并排显示 */
.rich-figure.is-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
/* 同行时保持各自的宽度比例，不被 flex 压缩 */
.rich-figure.is-row :deep(.figure-block) {
  flex: 0 0 auto;
  min-width: 0;
}
.rich-caption {
  margin-bottom: 2px;
  color: var(--text-3);
  font-size: 12px;
}
.rich-note {
  margin-bottom: 6px;
  padding: 5px 8px;
  border-radius: 6px;
  background: #fffbeb;
  color: #92400e;
  font-size: 12px;
  line-height: 1.6;
}
.rich-textarea {
  display: block;
  width: 100%;
  min-height: 3em;
  padding: 2px 4px;
  border: 1px dashed transparent;
  border-radius: 6px;
  background: transparent;
  color: #1a1a1a;
  font-family: inherit;
  font-size: inherit;
  line-height: inherit;
  resize: none;
  overflow: hidden;
  outline: none;
}
.rich-textarea:focus {
  border-color: var(--border-strong);
  background: #fafbfe;
}
.rich-textarea::placeholder {
  color: #a2a9b8;
}
.rich-placeholder {
  color: #a2a9b8;
  font-size: inherit;
  line-height: inherit;
}
</style>
