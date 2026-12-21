<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'
import { isTopOverlay, popOverlay, pushOverlay } from '../utils/dom'

const props = defineProps<{ title?: string; width?: number; zIndex?: number }>()
const emit = defineEmits<{ close: [] }>()

const dialogRef = ref<HTMLElement>()
/** 本弹窗在浮层栈中的身份：只有最上层的弹窗响应 Escape */
const token = Symbol('modal')
/** 打开前的焦点元素，关闭后还原 */
let restoreTarget: HTMLElement | null = null
let previousOverflow = ''

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusable(): HTMLElement[] {
  const root = dialogRef.value
  if (!root) return []
  // getClientRects 在 fixed 定位的子树里也可靠（offsetParent 对 fixed 祖先会返回 null）
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.getClientRects().length > 0 || element === document.activeElement
  )
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (!isTopOverlay(token)) return
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key !== 'Tab') return
  const items = focusable()
  if (!items.length) {
    event.preventDefault()
    dialogRef.value?.focus()
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement as HTMLElement | null
  if (event.shiftKey && (active === first || active === dialogRef.value)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}

onMounted(async () => {
  restoreTarget = document.activeElement as HTMLElement | null
  previousOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  pushOverlay(token)
  document.addEventListener('keydown', onKeydown, true)
  await nextTick()
  const items = focusable()
  // 优先聚焦内容区控件，其次是关闭按钮，都没有则聚焦对话框本身
  const preferred = items.find((element) => !element.classList.contains('modal-close'))
  ;(preferred ?? items[0] ?? dialogRef.value)?.focus()
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  popOverlay(token)
  document.body.style.overflow = previousOverflow
  restoreTarget?.focus?.()
  restoreTarget = null
})
</script>

<template>
  <teleport to="body">
    <div
      class="modal-mask"
      :style="props.zIndex ? { zIndex: props.zIndex } : undefined"
      @mousedown.self="emit('close')"
    >
      <div
        ref="dialogRef"
        class="modal"
        role="dialog"
        aria-modal="true"
        :aria-label="props.title"
        tabindex="-1"
        :style="{ width: props.width ? props.width + 'px' : undefined }"
      >
        <div class="modal-header">
          <div class="modal-title">{{ props.title }}</div>
          <button class="modal-close" type="button" aria-label="关闭" @click="emit('close')"><X :size="16" /></button>
        </div>
        <div class="modal-description hint"><slot name="description" /></div>
        <div class="modal-body"><slot /></div>
        <div class="modal-actions"><slot name="actions" /></div>
      </div>
    </div>
  </teleport>
</template>
