<script setup lang="ts">
import { computed, onBeforeUnmount, provide, toRaw, watch } from 'vue'
import type { JSONContent } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import { editorExtensions } from '../editor/extensions'
import { FIGURE_SOURCE_KEY } from '../editor/figureContext'
import type { ContentDoc } from '../types'

const props = withDefaults(
  defineProps<{
    modelValue: ContentDoc
    variant?: 'plain' | 'paper'
    readonly?: boolean
    sourceImage?: string
  }>(),
  { variant: 'plain', readonly: false, sourceImage: '' }
)

const emit = defineEmits<{ (event: 'update:modelValue', value: ContentDoc): void }>()

provide(
  FIGURE_SOURCE_KEY,
  computed(() => props.sourceImage)
)

/** 本编辑器最近一次发出的文档：父组件原样写回时按引用跳过，避免每次按键全文序列化 */
let lastEmitted: ContentDoc | null = null
let syncTimer: ReturnType<typeof setTimeout> | null = null

const editor = useEditor({
  content: props.modelValue as unknown as JSONContent,
  extensions: editorExtensions,
  editable: !props.readonly,
  editorProps: {
    attributes: {
      class: 'content-editor-body',
      spellcheck: 'false'
    }
  },
  onUpdate: ({ editor: instance }) => {
    const doc = instance.getJSON() as unknown as ContentDoc
    lastEmitted = doc
    emit('update:modelValue', doc)
  }
})

watch(
  () => props.modelValue,
  (value) => {
    const instance = editor.value
    if (!instance) return
    if (lastEmitted && (value === lastEmitted || toRaw(value) === lastEmitted)) return
    if (props.readonly) {
      // 只读预览防抖同步：主编辑器连续输入时不必每键都序列化并重解析整篇文档
      if (syncTimer) clearTimeout(syncTimer)
      syncTimer = setTimeout(() => {
        syncTimer = null
        const current = editor.value
        if (!current) return
        const latest = props.modelValue
        if (JSON.stringify(toRaw(latest)) === JSON.stringify(current.getJSON())) return
        current.commands.setContent(latest as unknown as JSONContent, false)
      }, 200)
      return
    }
    if (JSON.stringify(toRaw(value)) === JSON.stringify(instance.getJSON())) return
    instance.commands.setContent(value as unknown as JSONContent, false)
  }
)

watch(
  () => props.readonly,
  (value) => {
    editor.value?.setEditable(!value)
  }
)

onBeforeUnmount(() => {
  if (syncTimer) clearTimeout(syncTimer)
  editor.value?.destroy()
})
</script>

<template>
  <div
    class="content-editor"
    :class="{ 'content-editor--paper': variant === 'paper', 'content-editor--readonly': readonly }"
  >
    <EditorContent :editor="editor" />
  </div>
</template>

<style scoped>
.content-editor {
  border: 1px solid var(--border-strong);
  border-radius: 9px;
  background: #fff;
  padding: 9px 11px;
}
.content-editor :deep(.content-editor-body) {
  min-height: 110px;
  outline: none;
  color: var(--text);
  font-size: 13.5px;
  line-height: 1.85;
  white-space: pre-wrap;
  word-break: break-word;
}
.content-editor :deep(.content-editor-body p) {
  margin: 0 0 8px;
}
.content-editor :deep(.content-editor-body p:last-child) {
  margin-bottom: 0;
}
.content-editor :deep(.ProseMirror-selectednode) {
  border-radius: 6px;
}
.content-editor :deep(.katex) {
  font-size: 1.02em;
}
.content-editor :deep(.katex-error) {
  color: #dc2626 !important;
}

/* 纸张视图 */
.content-editor--paper {
  border: 0;
  border-radius: 0;
  background: transparent;
  padding: 0;
}
.content-editor--paper :deep(.content-editor-body) {
  min-height: 0;
  color: #1a1a1a;
  font-family: 'SimSun', 'Songti SC', 'Noto Serif CJK SC', 'Source Han Serif SC', serif;
  font-size: var(--paper-base-size, 17px);
  line-height: var(--paper-line-height, 1.95);
  /* 与答案区保持一致：不原样保留空格，公式前后不再多出空白 */
  white-space: normal;
  word-break: break-word;
}
.content-editor--paper :deep(.content-editor-body p) {
  margin: 0;
}
.content-editor--paper :deep(.content-editor-body p[data-align='center']) {
  text-align: center;
}
.content-editor--paper :deep(.content-editor-body p[data-align='right']) {
  text-align: right;
}
.content-editor--paper :deep(.content-editor-body p[data-indent='1']) {
  text-indent: 1em;
}
.content-editor--paper :deep(.content-editor-body p[data-indent='2']) {
  text-indent: 2em;
}
.content-editor--paper :deep(.content-editor-body p[data-indent='3']) {
  text-indent: 3em;
}
.content-editor--paper :deep(.content-editor-body p[data-size='large']) {
  font-size: 1.18em;
}
.content-editor--paper :deep(.content-editor-body p[data-size='small']) {
  font-size: 0.86em;
}
.content-editor--paper :deep(.content-editor-body p[data-gap-before='1']) {
  margin-top: 0.9em;
}
.content-editor--paper :deep(.content-editor-body p[data-gap-before='2']) {
  margin-top: 1.8em;
}
.content-editor--paper :deep(.content-editor-body p[data-gap-before='3']) {
  margin-top: 2.7em;
}
/* 纸张视图：公式与图形的展示参数和答案区（.paper-richtext / .answer-block-text）保持一致 */
.content-editor--paper :deep(.katex) {
  font-size: 1.05em;
}
.content-editor--paper :deep(.katex-display) {
  margin: 0.35em 0;
  overflow-x: auto;
  overflow-y: hidden;
}
.content-editor--paper :deep(.math-node) {
  padding: 0;
}
.content-editor--paper :deep(.math-node.is-block) {
  background: transparent;
  border: 0;
  padding: 0;
  margin: 0;
}
.content-editor--paper :deep(.figure-node) {
  background: transparent;
  border: 0;
  padding: 0;
}
.content-editor--paper :deep(.figure-block) {
  background: transparent;
  border: 0;
  padding: 0;
}
.content-editor--paper:not(.content-editor--readonly) :deep(.figure-node) {
  outline: 1px dashed var(--border);
  outline-offset: 4px;
  border-radius: 4px;
}
.content-editor--readonly :deep(.content-editor-body) {
  cursor: default;
}
</style>
