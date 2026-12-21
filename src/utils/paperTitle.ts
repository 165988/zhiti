import type { Paper, PaperTitleAlign, PaperTitleFontFamily, PaperTitleOverride } from '../types'

/**
 * 原卷大标题替换：
 * - 只支持 PDF 与扫描件（Word 试卷不提供该功能）；
 * - 在大标题区域先用白底覆盖原印刷标题，再按字体/字号/对齐绘制新标题；
 * - 排版逻辑全部是纯函数，绘制与测量通过回调注入，便于测试。
 */

export const PAPER_TITLE_STORAGE_KEY = 'paper.titleOverrides'
export const PAPER_TITLE_STORAGE_VERSION = 1

/** 默认大标题区域：第 1 页顶部横向一条（归一化 x/y/w/h） */
export const DEFAULT_TITLE_BBOX: [number, number, number, number] = [0.08, 0.03, 0.84, 0.1]
/** 默认字号：页面高度的 6% */
export const DEFAULT_TITLE_FONT_SIZE = 0.06
export const MIN_TITLE_BBOX_W = 0.08
export const MIN_TITLE_BBOX_H = 0.02
const MIN_TITLE_FONT_SIZE = 0.02
const MAX_TITLE_FONT_SIZE = 0.2

export interface PaperTitleFontOption {
  value: PaperTitleFontFamily
  label: string
  stack: string
}

/** 字体只用系统常见中文字体：导出时绘制到 canvas，无需额外字体文件 */
export const PAPER_TITLE_FONTS: PaperTitleFontOption[] = [
  {
    value: 'serif',
    label: '宋体',
    stack: '"SimSun", "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", serif'
  },
  {
    value: 'sans',
    label: '黑体',
    stack: '"SimHei", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif'
  }
]

export const PAPER_TITLE_ALIGN_OPTIONS: { value: PaperTitleAlign; label: string }[] = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '居中' },
  { value: 'right', label: '右对齐' }
]

export function titleFontStack(family: PaperTitleFontFamily): string {
  return (PAPER_TITLE_FONTS.find((item) => item.value === family) ?? PAPER_TITLE_FONTS[0]).stack
}

/** PDF、扫描图片以及由它们组成的混合试卷可以改大标题；Word 试卷不支持 */
export function isPaperTitleEditable(paper: Pick<Paper, 'source_type'>): boolean {
  return paper.source_type !== 'docx'
}

/** 试卷当前对外显示的大标题：有替换文本时用替换文本，否则用试卷名称 */
export function effectivePaperTitle(paper: Pick<Paper, 'title'>, override?: PaperTitleOverride | null): string {
  const text = override?.text?.trim()
  return text || paper.title
}

function toNumber(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

/** 归一化一条大标题替换配置；文本为空或不是对象时返回 null */
export function normalizeTitleOverride(raw: unknown): PaperTitleOverride | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  const text = typeof source.text === 'string' ? source.text.replace(/\r\n?/g, '\n').trim() : ''
  if (!text) return null

  const page = Math.max(1, Math.round(toNumber(source.page, 1)))

  let bbox: [number, number, number, number] = [...DEFAULT_TITLE_BBOX]
  if (Array.isArray(source.bbox) && source.bbox.length >= 4) {
    const values = source.bbox.slice(0, 4).map((value) => Number(value))
    if (values.every((value) => Number.isFinite(value))) {
      const x = clamp(values[0], 0, 1 - MIN_TITLE_BBOX_W)
      const y = clamp(values[1], 0, 1 - MIN_TITLE_BBOX_H)
      const w = clamp(values[2], MIN_TITLE_BBOX_W, 1 - x)
      const h = clamp(values[3], MIN_TITLE_BBOX_H, 1 - y)
      bbox = [round3(x), round3(y), round3(w), round3(h)]
    }
  }

  const fontFamily: PaperTitleFontFamily = source.fontFamily === 'sans' ? 'sans' : 'serif'
  const align: PaperTitleAlign =
    source.align === 'left' || source.align === 'right' || source.align === 'center' ? source.align : 'center'
  const fontSize = round3(
    clamp(toNumber(source.fontSize, DEFAULT_TITLE_FONT_SIZE), MIN_TITLE_FONT_SIZE, MAX_TITLE_FONT_SIZE)
  )
  const bold = source.bold !== false
  const updatedAt = typeof source.updatedAt === 'string' && source.updatedAt ? source.updatedAt : undefined

  return {
    text,
    page,
    bbox,
    fontFamily,
    fontSize,
    bold,
    align,
    ...(updatedAt ? { updatedAt } : {})
  }
}

/** 读取 settings 里按试卷 id 保存的大标题替换表；兼容直接传 map 的旧形态 */
export function normalizeTitleOverrideMap(raw: unknown): Record<number, PaperTitleOverride> {
  const result: Record<number, PaperTitleOverride> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  const container = raw as Record<string, unknown>
  const source =
    container.overrides && typeof container.overrides === 'object' && !Array.isArray(container.overrides)
      ? (container.overrides as Record<string, unknown>)
      : container
  for (const [key, value] of Object.entries(source)) {
    if (key === 'version' || key === 'overrides') continue
    const paperId = Number(key)
    if (!Number.isInteger(paperId) || paperId <= 0) continue
    const normalized = normalizeTitleOverride(value)
    if (normalized) result[paperId] = normalized
  }
  return result
}

export interface TitleLayoutOptions {
  /** 可用宽度（px） */
  maxWidth: number
  /** 可用高度（px） */
  maxHeight: number
  /** 起始字号（px） */
  baseFontPx: number
  /** 给定字号下测量一段文字的宽度（px） */
  measure: (text: string, fontPx: number) => number
  /** 行高倍数，默认 1.25 */
  lineHeightRatio?: number
  /** 最小字号（px），默认起始字号的 42% */
  minFontPx?: number
}

export interface TitleLayout {
  lines: string[]
  fontPx: number
  lineHeight: number
}

/**
 * 大标题排版：按字符自动换行；在高度放不下时逐级缩小字号，直到整段文字能放进区域。
 * 返回最终字号与每行文字，绘制端据此居中排布。
 */
export function layoutTitleLines(text: string, options: TitleLayoutOptions): TitleLayout {
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const safeParagraphs = paragraphs.length ? paragraphs : ['']
  const ratio = options.lineHeightRatio ?? 1.25
  const maxWidth = Math.max(1, options.maxWidth)
  const maxHeight = Math.max(1, options.maxHeight)
  const baseFont = Math.max(1, options.baseFontPx)
  const minFont = Math.max(6, Math.min(baseFont, options.minFontPx ?? baseFont * 0.42))
  const step = Math.max(0.5, baseFont / 40)

  const build = (fontPx: number): TitleLayout => {
    const lineHeight = fontPx * ratio
    const lines: string[] = []
    for (const paragraph of safeParagraphs) {
      let current = ''
      for (const char of Array.from(paragraph)) {
        const candidate = current + char
        if (current && options.measure(candidate, fontPx) > maxWidth) {
          lines.push(current)
          current = char === ' ' ? '' : char
        } else {
          current = candidate
        }
      }
      lines.push(current)
    }
    return { lines, fontPx, lineHeight }
  }

  const initial = build(baseFont)
  if (initial.lines.length * initial.lineHeight <= maxHeight) return initial

  for (let size = baseFont - step; size >= minFont; size -= step) {
    const layout = build(size)
    if (layout.lines.length * layout.lineHeight <= maxHeight) return layout
  }
  // 最小字号仍放不下：按最小字号返回，绘制端按区域裁剪，避免文字溢出覆盖其他内容
  return build(minFont)
}

/**
 * 在页面上叠加替换后的大标题：先用白底覆盖 bbox，再在区域里绘制新标题。
 * pageNo 传入时只在配置的页码生效。返回是否实际绘制。
 */
export function applyTitleOverride(
  canvas: HTMLCanvasElement,
  override: PaperTitleOverride | null | undefined,
  pageNo?: number
): boolean {
  if (!override) return false
  const normalized = normalizeTitleOverride(override)
  if (!normalized) return false
  if (pageNo !== undefined && normalized.page !== pageNo) return false
  const ctx = canvas.getContext('2d')
  if (!ctx) return false
  const width = canvas.width
  const height = canvas.height
  if (width <= 0 || height <= 0) return false

  const [bxRatio, byRatio, bwRatio, bhRatio] = normalized.bbox
  const bx = bxRatio * width
  const by = byRatio * height
  const bw = bwRatio * width
  const bh = bhRatio * height
  const weight = normalized.bold ? '700' : '400'
  const family = titleFontStack(normalized.fontFamily)

  const measure = (line: string, fontPx: number): number => {
    ctx.font = `${weight} ${fontPx}px ${family}`
    return ctx.measureText(line).width
  }
  const baseFontPx = Math.max(8, normalized.fontSize * height)
  const layout = layoutTitleLines(normalized.text, { maxWidth: bw, maxHeight: bh, baseFontPx, measure })

  ctx.save()
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(bx, by, bw, bh)
  ctx.beginPath()
  ctx.rect(bx, by, bw, bh)
  ctx.clip()

  ctx.fillStyle = '#111111'
  ctx.textBaseline = 'middle'
  ctx.textAlign = normalized.align === 'left' ? 'left' : normalized.align === 'right' ? 'right' : 'center'
  ctx.font = `${weight} ${layout.fontPx}px ${family}`

  const anchor = normalized.align === 'left' ? bx : normalized.align === 'right' ? bx + bw : bx + bw / 2
  const blockHeight = layout.lines.length * layout.lineHeight
  const top = by + Math.max(0, (bh - blockHeight) / 2)
  layout.lines.forEach((line, index) => {
    ctx.fillText(line, anchor, top + layout.lineHeight * (index + 0.5))
  })
  ctx.restore()
  return true
}
