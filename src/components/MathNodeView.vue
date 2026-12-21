<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { NodeViewProps } from '@tiptap/core'
import { NodeViewWrapper } from '@tiptap/vue-3'
import katex from 'katex'
import 'katex/contrib/mhchem'
import { escapeHtml } from '../utils/mathText'

const props = defineProps<NodeViewProps>()

const editing = ref(false)
const draft = ref('')
const error = ref('')
const input = ref<HTMLTextAreaElement | null>(null)
const popover = ref<HTMLElement | null>(null)

const display = computed(() => !!props.node.attrs.display)
const latex = computed(() => String(props.node.attrs.latex || ''))
const blockAlign = computed(() => String(props.node.attrs.align || 'center'))
const blockSize = computed(() => String(props.node.attrs.size || 'normal'))
const blockGap = computed(() => {
  const value = Number(props.node.attrs.gapBefore ?? 1)
  return Number.isFinite(value) ? Math.max(0, Math.min(3, value)) : 1
})
const blockStyle = computed(() => {
  if (!display.value) return undefined
  const style: Record<string, string> = { marginTop: `${blockGap.value * 0.9}em` }
  if (blockSize.value === 'large') style.fontSize = '1.18em'
  else if (blockSize.value === 'small') style.fontSize = '0.86em'
  return style
})

function render(source: string, throwOnError: boolean): string {
  try {
    return katex.renderToString(source, {
      displayMode: display.value,
      throwOnError,
      strict: 'ignore',
      trust: false
    })
  } catch {
    return escapeHtml(source)
  }
}

function check(source: string): boolean {
  try {
    katex.renderToString(source, { displayMode: display.value, throwOnError: true, strict: 'ignore', trust: false })
    return true
  } catch {
    return false
  }
}

const failed = computed(() => !check(latex.value))
const renderedHtml = computed(() => render(latex.value, false))
/** 编辑框里的实时预览：与正文渲染同一套参数 */
const previewHtml = computed(() => render(draft.value, false))
const previewFailed = computed(() => !check(draft.value))

function startEdit() {
  if (editing.value || !props.editor.isEditable) return
  draft.value = latex.value
  error.value = ''
  editing.value = true
  nextTick(() => {
    input.value?.focus()
    input.value?.select()
  })
}

function onWrapperClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('.math-popover')) return
  if (editing.value) return
  startEdit()
}

function commit(): boolean {
  const source = draft.value.trim()
  if (!source) {
    error.value = '公式不能为空'
    return false
  }
  if (!check(source)) {
    error.value = 'LaTeX 语法有误，请修正后再应用'
    return false
  }
  props.updateAttributes({ latex: source })
  editing.value = false
  error.value = ''
  return true
}

function cancel() {
  editing.value = false
  error.value = ''
}

/** 点击空白处应用：点在弹框和公式之外即提交，语法有误时保留弹框并提示 */
function onDocumentMouseDown(event: MouseEvent) {
  if (!editing.value) return
  const target = event.target as Node | null
  if (!target) return
  if (popover.value?.contains(target)) return
  if ((event.target as HTMLElement | null)?.closest?.('.math-node') === wrapperEl()) return
  commit()
}

function wrapperEl(): HTMLElement | null {
  return popover.value?.parentElement ?? null
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    cancel()
  }
}

watch(editing, (open) => {
  if (open) document.addEventListener('mousedown', onDocumentMouseDown, true)
  else document.removeEventListener('mousedown', onDocumentMouseDown, true)
})

onBeforeUnmount(() => document.removeEventListener('mousedown', onDocumentMouseDown, true))
</script>

<template>
  <NodeViewWrapper
    as="span"
    class="math-node"
    :class="{ 'is-block': display, 'is-selected': selected, 'is-editing': editing }"
    :data-align="display ? blockAlign : undefined"
    :style="blockStyle"
    contenteditable="false"
    @click.stop="onWrapperClick"
  >
    <span class="math-render" title="点击修改 LaTeX" v-html="renderedHtml"></span>
    <span v-if="failed" class="math-warning" title="LaTeX 语法可能有误">!</span>

    <!-- 浮层不参与排版：公式本身始终按渲染结果占位 -->
    <span v-if="editing" ref="popover" class="math-popover" @mousedown.stop @click.stop @keydown="onKeydown">
      <textarea
        ref="input"
        v-model="draft"
        class="math-input"
        :rows="display ? 3 : 2"
        spellcheck="false"
        placeholder="输入 LaTeX，不要带 $ 定界符"
      />
      <span class="math-preview" :class="{ 'is-failed': previewFailed }" v-html="previewHtml"></span>
      <span v-if="error" class="math-error">{{ error }}</span>
      <span class="math-hint">点击空白处应用 · Esc 取消</span>
    </span>
  </NodeViewWrapper>
</template>

<style scoped>
.math-node {
  position: relative;
  display: inline-block;
  vertical-align: baseline;
  border-radius: 5px;
  padding: 0 2px;
  max-width: 100%;
}
.math-node .math-render {
  cursor: pointer;
  max-width: 100%;
}
.math-node.is-block {
  display: block;
  width: 100%;
  padding: 6px 8px;
  margin: 4px 0;
  background: #f8fafc;
  border: 1px solid var(--border);
  border-radius: 7px;
}
.math-node.is-block .math-render {
  overflow-x: auto;
  overflow-y: hidden;
}
.math-node.is-block[data-align='left'] :deep(.katex-display) {
  text-align: left;
}
.math-node.is-block[data-align='right'] :deep(.katex-display) {
  text-align: right;
}
.math-node.is-selected,
.math-node.is-editing {
  box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.35);
}
.math-warning {
  display: inline-grid;
  place-items: center;
  width: 14px;
  height: 14px;
  border: 1px solid #dc2626;
  border-radius: 50%;
  color: #dc2626;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}
.math-popover {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: max(260px, 100%);
  max-width: min(380px, 80vw);
  padding: 8px;
  border: 1px solid var(--border-strong);
  border-radius: 9px;
  background: #fff;
  box-shadow: var(--shadow-lg);
  font-family:
    system-ui,
    -apple-system,
    'Segoe UI',
    sans-serif;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text);
  cursor: default;
}
.math-input {
  width: 100%;
  padding: 6px 7px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text);
  background: #fff;
  resize: vertical;
}
.math-preview {
  display: block;
  max-width: 100%;
  overflow-x: auto;
  padding: 4px 6px;
  border-radius: 6px;
  background: #f8fafc;
}
.math-preview.is-failed {
  outline: 1px dashed #dc2626;
}
.math-error {
  color: #dc2626;
  font-size: 11px;
}
.math-hint {
  color: var(--text-3);
  font-size: 11px;
}
</style>
