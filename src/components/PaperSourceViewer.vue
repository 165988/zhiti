<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { GripHorizontal, X } from 'lucide-vue-next'
import { isTopOverlay, popOverlay, pushOverlay } from '../utils/dom'

const props = defineProps<{
  image: string
  answerImage: string
  /** 只打开其中一个面板；不传则两个都开 */
  initial?: 'source' | 'answer'
}>()
const emit = defineEmits<{ close: [] }>()

type PanelKey = 'source' | 'answer'

function initialOpen(): Record<PanelKey, boolean> {
  return {
    source: props.initial !== 'answer' && !!props.image,
    answer: props.initial !== 'source' && !!props.answerImage
  }
}

const token = Symbol('paper-source-viewer')
const open = ref<Record<PanelKey, boolean>>(initialOpen())
const offsets = ref<Record<PanelKey, { x: number; y: number }>>({ source: { x: 0, y: 0 }, answer: { x: 0, y: 0 } })

const panels = computed(() =>
  [
    { key: 'source' as const, title: '原图裁剪', src: props.image },
    { key: 'answer' as const, title: '答案原图', src: props.answerImage }
  ].filter((panel) => open.value[panel.key] && !!panel.src)
)
const single = computed(() => panels.value.length === 1)

let drag: { key: PanelKey; startX: number; startY: number; originX: number; originY: number } | null = null

function startDrag(key: PanelKey, event: PointerEvent) {
  if (event.button !== 0) return
  drag = {
    key,
    startX: event.clientX,
    startY: event.clientY,
    originX: offsets.value[key].x,
    originY: offsets.value[key].y
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onDrag(key: PanelKey, event: PointerEvent) {
  if (!drag || drag.key !== key) return
  offsets.value[key] = {
    x: drag.originX + event.clientX - drag.startX,
    y: drag.originY + event.clientY - drag.startY
  }
}

function endDrag() {
  drag = null
}

function panelStyle(key: PanelKey): Record<string, string> {
  return { transform: `translate(${offsets.value[key].x}px, ${offsets.value[key].y}px)` }
}

/** 单个关闭；两个都关掉后整体退出 */
function closePanel(key: PanelKey) {
  open.value[key] = false
  if (!open.value.source && !open.value.answer) emit('close')
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !isTopOverlay(token)) return
  event.stopPropagation()
  emit('close')
}

watch(
  () => [props.image, props.answerImage] as const,
  () => {
    open.value = initialOpen()
  }
)

onMounted(() => {
  pushOverlay(token)
  document.addEventListener('keydown', onKeydown, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  popOverlay(token)
})
</script>

<template>
  <teleport to="body">
    <div class="source-viewer" role="dialog" aria-modal="true" aria-label="查看原图">
      <section v-for="panel in panels" :key="panel.key" class="source-slot" :class="{ 'source-slot--single': single }">
        <div class="source-card" :style="panelStyle(panel.key)">
          <header
            class="source-card-head"
            @pointerdown="startDrag(panel.key, $event)"
            @pointermove="onDrag(panel.key, $event)"
            @pointerup="endDrag"
            @pointercancel="endDrag"
          >
            <GripHorizontal :size="14" />
            <span>{{ panel.title }}</span>
            <span v-if="panel.key === 'answer'" class="source-card-tools" @pointerdown.stop>
              <slot name="answer-actions" />
            </span>
            <button
              type="button"
              class="source-card-close"
              title="关闭"
              aria-label="关闭"
              @pointerdown.stop
              @click="closePanel(panel.key)"
            >
              <X :size="14" />
            </button>
          </header>
          <div class="source-card-body">
            <img :src="panel.src" :alt="panel.title" draggable="false" />
          </div>
        </div>
      </section>
    </div>
  </teleport>
</template>

<style scoped>
.source-viewer {
  position: fixed;
  inset: 0;
  z-index: 1100;
  background: transparent;
  pointer-events: none;
}
.source-slot {
  position: absolute;
  top: 24px;
  left: 4vw;
  width: min(46vw, 560px);
  max-height: calc(100% - 48px);
  pointer-events: auto;
}
.source-slot + .source-slot {
  left: 52vw;
}
.source-slot--single,
.source-slot--single + .source-slot {
  left: 50%;
  transform: translateX(-50%);
}
.source-card {
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}
.source-card-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 8px 8px 12px;
  border-bottom: 1px solid var(--border);
  background: #f7f8fb;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.source-card-head:active {
  cursor: grabbing;
}
.source-card-tools {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.source-card-close {
  margin-left: auto;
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
.source-card-close:hover {
  background: var(--border);
  color: var(--text);
}
.source-card-body {
  min-height: 0;
  overflow: auto;
  padding: 10px;
}
.source-card-body img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 6px;
  background: #fff;
}
</style>
