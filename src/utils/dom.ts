/** 事件目标是否处于文本输入状态：全局快捷键在此类目标上应让位 */
export function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element) return false
  const tag = element.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable
}

/** 已打开的浮层栈（后打开的在上）：Escape 只交给最上层的浮层处理 */
const overlayStack: symbol[] = []

export function pushOverlay(token: symbol): void {
  overlayStack.push(token)
}

export function popOverlay(token: symbol): void {
  const index = overlayStack.lastIndexOf(token)
  if (index >= 0) overlayStack.splice(index, 1)
}

export function isTopOverlay(token: symbol): boolean {
  return overlayStack[overlayStack.length - 1] === token
}
