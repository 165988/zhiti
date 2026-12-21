<script setup lang="ts">
import { computed, inject } from 'vue'
import type { NodeViewProps } from '@tiptap/core'
import { NodeViewWrapper } from '@tiptap/vue-3'
import FigureBlock from './FigureBlock.vue'
import { FIGURE_SOURCE_KEY } from '../editor/figureContext'

/** 题目里的图形节点：展示与调整全部交给公共的 FigureBlock，这里只做属性读写 */
const props = defineProps<NodeViewProps>()

const sourceImage = inject(
  FIGURE_SOURCE_KEY,
  computed(() => '')
)

const bbox = computed(() => {
  const value = props.node.attrs.bbox
  return Array.isArray(value) && value.length >= 4
    ? (value.slice(0, 4).map((item: unknown) => Number(item)) as [number, number, number, number])
    : null
})
</script>

<template>
  <NodeViewWrapper as="div" class="figure-node" :class="{ 'is-selected': selected }" contenteditable="false">
    <FigureBlock
      :src="String(node.attrs.src || '')"
      :source-image="sourceImage"
      :bbox="bbox"
      :width="Number(node.attrs.width ?? 1)"
      :align="(node.attrs.align as 'left' | 'center' | 'right') || 'center'"
      :offset-x="typeof node.attrs.offsetX === 'number' ? node.attrs.offsetX : undefined"
      :gap-before="Number(node.attrs.gapBefore ?? 1)"
      :editable="editor.isEditable"
      :unresolved="!!node.attrs.unresolved"
      :crop-to-data-url="true"
      @update:width="(value) => props.updateAttributes({ width: value })"
      @update:offset-x="(value) => props.updateAttributes({ offsetX: value })"
      @crop="(payload) => props.updateAttributes({ src: payload.src, bbox: payload.bbox, unresolved: false })"
      @remove="deleteNode?.()"
    />
  </NodeViewWrapper>
</template>

<style scoped>
.figure-node {
  display: block;
}
.figure-node.is-selected :deep(.figure-block) {
  box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.35);
}
.figure-node.is-selected :deep(.figure-handle) {
  opacity: 1;
}
.figure-node.is-selected :deep(.figure-bar) {
  visibility: visible;
  opacity: 1;
}
</style>
