import type { ContentDoc, ContentNode, RichBlock, RichImageBlock } from '../types'

/**
 * 题目文档的纯结构工具：不依赖 KaTeX 等渲染库，
 * 供 store 等启动路径使用，避免把渲染重库拖进首屏主包。
 */

/** 把结构化内容压平成纯文本，供搜索、AI 分析与旧导出使用 */
export function docToPlainText(doc: ContentDoc | undefined | null): string {
  if (!doc?.content) return ''
  const lines: string[] = []
  for (const node of doc.content) {
    if (node.type === 'paragraph') {
      let line = ''
      for (const child of node.content ?? []) {
        if (child.type === 'text') line += (child.text ?? '').replace(/\u2060/g, '')
        else if (child.type === 'mathInline') line += `$${child.attrs?.latex ?? ''}$`
      }
      if (line.trim()) lines.push(line)
    } else if (node.type === 'mathBlock') {
      lines.push(`$$${node.attrs?.latex ?? ''}$$`)
    } else if (node.type === 'figure') {
      lines.push('[图片]')
    }
  }
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 判断题目文档是否包含可导出的有效内容（非空段落、公式或已裁剪图形） */
export function hasContentDoc(doc: ContentDoc | undefined | null): boolean {
  return (doc?.content ?? []).some((node) => {
    if (node.type === 'paragraph') {
      return (node.content ?? []).some(
        (child) => (child.type === 'text' && !!child.text?.trim()) || child.type === 'mathInline'
      )
    }
    if (node.type === 'mathBlock') return true
    if (node.type === 'figure') return !!node.attrs?.src
    return false
  })
}

export function summarizeContent(doc: ContentDoc | undefined | null): {
  paragraphs: number
  math: number
  figures: number
  unresolved: number
} {
  const result = { paragraphs: 0, math: 0, figures: 0, unresolved: 0 }
  for (const node of doc?.content ?? []) {
    if (node.type === 'paragraph') {
      const hasText = (node.content ?? []).some(
        (child) => (child.type === 'text' && child.text?.trim()) || child.type === 'mathInline'
      )
      if (hasText) result.paragraphs++
      result.math += (node.content ?? []).filter((child) => child.type === 'mathInline').length
    } else if (node.type === 'mathBlock') {
      result.math++
    } else if (node.type === 'figure') {
      result.figures++
      if (node.attrs?.unresolved) result.unresolved++
    }
  }
  return result
}

/** 整行独立公式：$$...$$（行首行尾不允许多余空白，保证来回转换一字不差） */
const DISPLAY_LINE = /^\$\$([\s\S]+?)\$\$$/
/** 行内公式：$...$ */
const INLINE_MATH = /\$([^$\n]+?)\$/g

function figureToBlock(node: ContentNode): RichImageBlock {
  const attrs = node.attrs ?? {}
  const raw = attrs.bbox
  const bbox =
    Array.isArray(raw) && raw.length >= 4
      ? (raw.slice(0, 4).map((value) => Number(value)) as [number, number, number, number])
      : null
  const align = attrs.align === 'left' || attrs.align === 'right' ? attrs.align : 'center'
  const offsetX = Number(attrs.offsetX)
  const block: RichImageBlock = {
    type: 'image',
    src: typeof attrs.src === 'string' ? attrs.src : '',
    bbox,
    width: Number(attrs.width ?? 1) || 1,
    align,
    gapBefore: Number(attrs.gapBefore ?? 1),
    unresolved: !!attrs.unresolved
  }
  // 可选字段只在有值时写入，避免给旧数据平白添字段
  if (Number.isFinite(offsetX)) block.offsetX = Math.max(0, Math.min(1, offsetX))
  if (attrs.sameRow) block.sameRow = true
  return block
}

function blockToFigure(block: RichImageBlock): ContentNode {
  const attrs: Record<string, any> = {
    src: block.src ?? '',
    bbox: block.bbox ?? null,
    unresolved: !!block.unresolved,
    width: block.width,
    align: block.align,
    gapBefore: block.gapBefore ?? 1
  }
  if (block.offsetX !== undefined) attrs.offsetX = block.offsetX
  if (block.sameRow) attrs.sameRow = true
  return { type: 'figure', attrs }
}

/**
 * 题目文档 → 图文块：与答案区同一套渲染。
 * 连续的段落/独立公式合并成一个文字块（换行保留），图形按原位置变成图片块。
 * 空段落也保留成空行，保证「文本 → 文档 → 文本」来回不丢内容。
 */
export function docToBlocks(doc: ContentDoc | undefined | null): RichBlock[] {
  const blocks: RichBlock[] = []
  let pending: string[] = []
  const flush = () => {
    if (pending.length) blocks.push({ type: 'text', text: pending.join('\n') })
    pending = []
  }

  for (const node of doc?.content ?? []) {
    if (node.type === 'paragraph') {
      let line = ''
      for (const child of node.content ?? []) {
        if (child.type === 'text') line += (child.text ?? '').replace(/\u2060/g, '')
        else if (child.type === 'mathInline') line += `$${child.attrs?.latex ?? ''}$`
      }
      pending.push(line)
    } else if (node.type === 'mathBlock') {
      const latex = String(node.attrs?.latex ?? '')
      if (latex.trim()) pending.push(`$$${latex}$$`)
    } else if (node.type === 'figure') {
      flush()
      blocks.push(figureToBlock(node))
    }
  }
  flush()
  return blocks
}

/**
 * 一行文本 → 段落节点（行内 $...$ 拆成公式节点；整行 $$...$$ 变成独立公式节点）。
 * 公式内容按原样保存，保证「文本 → 文档 → 文本」来回一字不差。
 */
function lineToNode(line: string): ContentNode {
  const display = line.match(DISPLAY_LINE)
  if (display) return { type: 'mathBlock', attrs: { latex: display[1] } }

  const children: ContentNode[] = []
  let lastIndex = 0
  INLINE_MATH.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = INLINE_MATH.exec(line))) {
    if (match.index > lastIndex) children.push({ type: 'text', text: line.slice(lastIndex, match.index) })
    children.push({ type: 'mathInline', attrs: { latex: match[1] } })
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < line.length) children.push({ type: 'text', text: line.slice(lastIndex) })
  return { type: 'paragraph', content: children }
}

/** 图文块 → 题目文档：文字块按行拆成段落/公式节点，图片块变回图形节点 */
export function blocksToDoc(blocks: RichBlock[]): ContentDoc {
  const content: ContentNode[] = []
  for (const block of blocks) {
    if (block.type === 'text') {
      for (const line of block.text.replace(/\r\n/g, '\n').split('\n')) {
        content.push(lineToNode(line))
      }
    } else {
      content.push(blockToFigure(block))
    }
  }
  return { type: 'doc', content }
}

/** 图文块里的全部文字（图形不进文本，编辑时作为附图） */
export function blocksToText(blocks: RichBlock[]): string {
  return blocks
    .filter((block): block is Extract<RichBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

/** 图片块能否按行上移/下移：相邻是文字块或图片块都可以挪 */
export function canMoveFigure(blocks: RichBlock[], index: number, direction: -1 | 1): boolean {
  const neighbor = blocks[index + direction]
  return !!neighbor && (neighbor.type === 'text' || neighbor.type === 'image')
}

function imageWidth(block: RichImageBlock): number {
  const value = Number(block.width)
  return Number.isFinite(value) ? Math.max(0.1, Math.min(1, value)) : 1
}

/** 逐行累加图片宽度，确认每一行都放得下（sameRow 标记的图片与上一张同行） */
export function fitsInRows(blocks: RichBlock[]): boolean {
  let total = 0
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]
    if (block.type !== 'image') {
      total = 0
      continue
    }
    const prev = blocks[index - 1]
    total = prev && prev.type === 'image' && block.sameRow ? total + imageWidth(block) : imageWidth(block)
    if (total > 1.001) return false
  }
  return true
}

/**
 * 相邻两张图片之间的移动：
 * - 两张能放进同一行且还没并排：先并排（同层）；
 * - 已经并排再按一次：拆开并交换上下位置；
 * - 放不下：直接交换上下位置。
 */
function moveBesideFigure(blocks: RichBlock[], index: number, direction: -1 | 1): RichBlock[] | null {
  const neighborIndex = index + direction
  const figure = blocks[index]
  const neighbor = blocks[neighborIndex]
  if (figure.type !== 'image' || neighbor.type !== 'image') return null

  const joined = direction === -1 ? !!figure.sameRow : !!neighbor.sameRow
  if (!joined) {
    const candidate = blocks.map((block, position) => {
      if (position === neighborIndex) return { ...neighbor, sameRow: direction === 1 }
      if (position === index) return { ...figure, sameRow: direction === -1 }
      return block
    })
    if (fitsInRows(candidate)) return candidate
  }

  const swapped = blocks.slice()
  swapped[index] = { ...neighbor, sameRow: false }
  swapped[neighborIndex] = { ...figure, sameRow: false }
  return swapped
}

/** 去掉失效的同行标记：上一块不是图片时 sameRow 不再成立 */
export function clearDanglingSameRow<T extends RichBlock>(blocks: T[]): T[] {
  return blocks.map((block, index) => {
    if (block.type !== 'image' || !block.sameRow) return block
    const prev = blocks[index - 1]
    return (prev && prev.type === 'image' ? block : { ...block, sameRow: false }) as T
  })
}

export interface RowLayout {
  /** 每张图相对基础位置的平移量（px） */
  shifts: number[]
  /** 每张图最多还能往右挪多少（px）：到相邻图片为止，不会重叠 */
  maxes: number[]
  /** 整行空余（px）：offsetX 的换算基准 */
  span: number
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
}

/**
 * 同行多图的横向排布：
 * 每张图按 offsetX（0~1）在「整行空余」里右移，再统一解约束——
 * 1. 任何图都不会压到下一张（会挡住的那张自己停下）；
 * 2. 任何图都不会越出行容器右边界；
 * 3. 绝不把相邻图片推走：后面的图只会被前面的图「挡住」，不会因为前面的图想右移而跟着右移。
 * maxes 给出每张图当前还能往右挪的上限（受下一张图的当前位置限制）。
 */
export function solveRowLayout(widths: number[], offsets: number[], container: number, gap = 8): RowLayout {
  const count = widths.length
  if (!count) return { shifts: [], maxes: [], span: 0 }
  const used = widths.reduce((sum, width) => sum + width, 0) + gap * (count - 1)
  const span = Math.max(0, container - used)

  const base: number[] = []
  let cursor = 0
  for (let index = 0; index < count; index += 1) {
    base.push(cursor)
    cursor += widths[index] + gap
  }

  // 整行放不下时不挪动（保持原有堆叠表现），避免越界重叠
  if (span <= 0) return { shifts: base.map(() => 0), maxes: base.map(() => 0), span: 0 }

  // 每张图先各自按拖动结果定位：不越过自己的基础位置（不能往左）、也不越出右边界
  const positions = base.map((value, index) => {
    const desired = value + clamp01(Number(offsets[index])) * span
    return Math.min(desired, Math.max(value, container - widths[index]))
  })
  // 从右到左：被下一张图挡住时自己停下，不去推别人
  const last = count - 1
  for (let index = last - 1; index >= 0; index -= 1) {
    positions[index] = Math.min(positions[index], positions[index + 1] - widths[index] - gap)
  }

  const shifts = positions.map((value, index) => Math.max(0, value - base[index]))
  const maxes = positions.map((value, index) =>
    index < last ? Math.max(0, positions[index + 1] - widths[index] - gap - base[index]) : span
  )
  return { shifts, maxes, span }
}

/**
 * 把图片块挪到相邻文字块的上一行/下一行之间：
 * 上移 = 跨过上方文字块的最后一行；下移 = 跨过下方文字块的第一行。
 * 相邻是另一张图片时走 moveBesideFigure。
 * 挪不动时返回 null。
 */
export function moveFigureBlock(blocks: RichBlock[], index: number, direction: -1 | 1): RichBlock[] | null {
  const figure = blocks[index]
  if (!figure || figure.type !== 'image') return null
  const neighborIndex = index + direction
  const neighbor = blocks[neighborIndex]
  if (!neighbor) return null
  if (neighbor.type === 'image') return moveBesideFigure(blocks, index, direction)

  const lines = neighbor.text.replace(/\r\n/g, '\n').split('\n')
  if (!lines.length) return null
  const moved = direction === -1 ? lines.pop()! : lines.shift()!
  const rest = lines.join('\n')
  const restBlock: RichBlock[] = rest ? [{ type: 'text', text: rest }] : []
  const movedBlock: RichBlock[] = [{ type: 'text', text: moved }]

  const before = blocks.slice(0, Math.min(index, neighborIndex))
  const after = blocks.slice(Math.max(index, neighborIndex) + 1)
  return direction === -1
    ? [...before, ...restBlock, figure, ...movedBlock, ...after]
    : [...before, ...movedBlock, figure, ...restBlock, ...after]
}
