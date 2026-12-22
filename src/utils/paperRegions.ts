import type { Paper, PaperFontFamily, PaperRegionMode, PaperRegionOverride, PaperTextAlign } from '../types'

/**
 * 原卷任意区域替换：
 * - 只支持 PDF 与扫描件（Word 试卷不提供该功能）；
 * - 在任意页框选任意矩形，先用白底覆盖原内容，再写入新文字（或仅擦除）；
 * - 同一试卷可配置多个区域，按列表顺序依次叠加；
 * - 排版逻辑全部是纯函数，绘制与测量通过回调注入，便于测试。
 */

/** 新存储键：按试卷保存区域列表 */
export const PAPER_REGION_STORAGE_KEY = 'paper.regionOverrides'
export const PAPER_REGION_STORAGE_VERSION = 1
/** 旧大标题存储键：读取时自动迁移为一条 id = 'title' 的区域 */
export const LEGACY_PAPER_TITLE_STORAGE_KEY = 'paper.titleOverrides'

/** 默认大标题区域：第 1 页顶部横向一条（归一化 x/y/w/h） */
export const DEFAULT_TITLE_BBOX: [number, number, number, number] = [0.08, 0.03, 0.84, 0.1]
/** 新区域缺省框：正常由用户框选，这里只是缺失 bbox 时的兜底 */
export const DEFAULT_REGION_BBOX: [number, number, number, number] = [0.1, 0.1, 0.3, 0.06]
/** 旧大标题默认字号：页面高度的 6% */
export const DEFAULT_TITLE_FONT_SIZE = 0.06
/** 新区域默认字号：页面高度的 4.5% */
export const DEFAULT_REGION_FONT_SIZE = 0.045
export const MIN_REGION_BBOX_W = 0.08
export const MIN_REGION_BBOX_H = 0.02
export const MIN_REGION_FONT_SIZE = 0.02
export const MAX_REGION_FONT_SIZE = 0.2
/** 旧大标题迁移后的固定区域 id */
export const TITLE_REGION_ID = 'title'

export interface PaperRegionFontOption {
  value: PaperFontFamily
  label: string
  stack: string
}

/** 字体只用系统常见中文字体：导出时绘制到 canvas，无需额外字体文件 */
export const PAPER_REGION_FONTS: PaperRegionFontOption[] = [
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

export const PAPER_REGION_ALIGNS: { value: PaperTextAlign; label: string }[] = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '居中' },
  { value: 'right', label: '右对齐' }
]

export const PAPER_REGION_MODES: { value: PaperRegionMode; label: string; hint: string }[] = [
  { value: 'replace', label: '写新文字', hint: '白底覆盖原内容并写入新文字' },
  { value: 'blank', label: '仅擦除', hint: '只用白底盖住原内容，不写新文字' }
]

export function regionFontStack(family: PaperFontFamily): string {
  return (PAPER_REGION_FONTS.find((item) => item.value === family) ?? PAPER_REGION_FONTS[0]).stack
}

/** PDF、扫描图片以及由它们组成的混合试卷可以改区域；Word 试卷不支持 */
export function isPaperRegionEditable(paper: Pick<Paper, 'source_type'>): boolean {
  return paper.source_type !== 'docx'
}

/** 试卷对外显示的大标题：有可用标题文本时用文本，否则用试卷名称 */
export function effectivePaperTitle(paper: Pick<Paper, 'title'>, titleText?: string | null): string {
  const text = titleText?.trim()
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

function normalizeBbox(raw: unknown, fallback: [number, number, number, number]): [number, number, number, number] {
  if (Array.isArray(raw) && raw.length >= 4) {
    const values = raw.slice(0, 4).map((value) => Number(value))
    if (values.every((value) => Number.isFinite(value))) {
      const x = clamp(values[0], 0, 1 - MIN_REGION_BBOX_W)
      const y = clamp(values[1], 0, 1 - MIN_REGION_BBOX_H)
      const w = clamp(values[2], MIN_REGION_BBOX_W, 1 - x)
      const h = clamp(values[3], MIN_REGION_BBOX_H, 1 - y)
      return [round3(x), round3(y), round3(w), round3(h)]
    }
  }
  return [...fallback]
}

export interface NormalizeRegionOptions {
  id?: string
  bbox?: [number, number, number, number]
  fontSize?: number
  bold?: boolean
}

/**
 * 归一化一条区域替换配置：
 * - mode 缺省为 replace，replace 要求文字非空；blank 允许空文字（只擦除）；
 * - 旧数据没有 id / mode 时，按给定 options 补默认值；
 * - 不是对象或关键字段非法时返回 null。
 */
export function normalizeRegionOverride(
  raw: unknown,
  options: NormalizeRegionOptions = {}
): PaperRegionOverride | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  const mode: PaperRegionMode = source.mode === 'blank' ? 'blank' : 'replace'
  const rawText = typeof source.text === 'string' ? source.text.replace(/\r\n?/g, '\n').trim() : ''
  if (mode === 'replace' && !rawText) return null
  const text = mode === 'blank' ? '' : rawText

  const page = Math.max(1, Math.round(toNumber(source.page, 1)))
  const bbox = normalizeBbox(source.bbox, options.bbox ?? DEFAULT_REGION_BBOX)
  const fontFamily: PaperFontFamily = source.fontFamily === 'sans' ? 'sans' : 'serif'
  const align: PaperTextAlign =
    source.align === 'left' || source.align === 'right' || source.align === 'center' ? source.align : 'center'
  const fontSize = round3(
    clamp(
      toNumber(source.fontSize, options.fontSize ?? DEFAULT_REGION_FONT_SIZE),
      MIN_REGION_FONT_SIZE,
      MAX_REGION_FONT_SIZE
    )
  )
  const bold = typeof source.bold === 'boolean' ? source.bold : (options.bold ?? false)
  const rawId = typeof source.id === 'string' && source.id.trim() ? source.id.trim().slice(0, 64) : ''
  const id = rawId || options.id || `region-p${page}`
  const updatedAt = typeof source.updatedAt === 'string' && source.updatedAt ? source.updatedAt : undefined

  return {
    id,
    mode,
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

/** 旧大标题（无 id / mode）按标题默认样式迁移为一条区域配置 */
export function normalizeLegacyTitleRegion(raw: unknown): PaperRegionOverride | null {
  return normalizeRegionOverride(raw, {
    id: TITLE_REGION_ID,
    bbox: DEFAULT_TITLE_BBOX,
    fontSize: DEFAULT_TITLE_FONT_SIZE,
    bold: true
  })
}

/** 归一化一份试卷的区域列表；兼容旧版单条大标题对象 */
export function normalizeRegionList(raw: unknown): PaperRegionOverride[] {
  if (Array.isArray(raw)) {
    const result: PaperRegionOverride[] = []
    const seen = new Set<string>()
    for (const item of raw) {
      const normalized = normalizeRegionOverride(item)
      if (!normalized) continue
      let id = normalized.id
      let suffix = 2
      while (seen.has(id)) id = `${normalized.id}-${suffix++}`
      normalized.id = id
      seen.add(id)
      result.push(normalized)
    }
    return result
  }
  if (raw && typeof raw === 'object') {
    const legacy = normalizeLegacyTitleRegion(raw)
    return legacy ? [legacy] : []
  }
  return []
}

/** 读取 settings 里的区域映射：{ version, overrides: { [paperId]: 区域列表 } } */
export function normalizeRegionMap(raw: unknown): Record<number, PaperRegionOverride[]> {
  const result: Record<number, PaperRegionOverride[]> = {}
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
    const list = normalizeRegionList(value)
    if (list.length) result[paperId] = list
  }
  return result
}

export interface RegionLayoutOptions {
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

export interface RegionLayout {
  lines: string[]
  fontPx: number
  lineHeight: number
}

/**
 * 区域文字排版：按字符自动换行；在高度放不下时逐级缩小字号，直到整段文字能放进区域。
 * 返回最终字号与每行文字，绘制端据此居中排布。
 */
export function layoutRegionLines(text: string, options: RegionLayoutOptions): RegionLayout {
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

  const build = (fontPx: number): RegionLayout => {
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
 * 在页面上叠加一条区域替换：先用白底覆盖 bbox；blank 模式到此为止，
 * replace 模式再在区域内绘制新文字（自动换行、必要时缩字）。
 * pageNo 传入时只在配置的页码生效。返回是否实际绘制。
 */
export function applyRegionOverride(
  canvas: HTMLCanvasElement,
  region: PaperRegionOverride | null | undefined,
  pageNo?: number
): boolean {
  if (!region) return false
  const normalized = normalizeRegionOverride(region)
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

  ctx.save()
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(bx, by, bw, bh)
  if (normalized.mode === 'blank') {
    ctx.restore()
    return true
  }

  const weight = normalized.bold ? '700' : '400'
  const family = regionFontStack(normalized.fontFamily)
  const measure = (line: string, fontPx: number): number => {
    ctx.font = `${weight} ${fontPx}px ${family}`
    return ctx.measureText(line).width
  }
  const baseFontPx = Math.max(8, normalized.fontSize * height)
  const layout = layoutRegionLines(normalized.text, { maxWidth: bw, maxHeight: bh, baseFontPx, measure })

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

/** 把一份试卷的全部区域按顺序叠加到指定页，返回实际绘制的区域数量 */
export function applyRegionOverrides(
  canvas: HTMLCanvasElement,
  regions: PaperRegionOverride[] | null | undefined,
  pageNo?: number
): number {
  if (!regions?.length) return 0
  let applied = 0
  for (const region of regions) {
    if (pageNo !== undefined && region.page !== pageNo) continue
    if (applyRegionOverride(canvas, region, pageNo)) applied += 1
  }
  return applied
}

/** 判断某页是否存在区域替换（切题/预览等场景用于快速跳过） */
export function regionsOnPage(
  regions: PaperRegionOverride[] | null | undefined,
  pageNo: number
): PaperRegionOverride[] {
  if (!regions?.length) return []
  return regions.filter((region) => region.page === pageNo)
}

/** 按新框选的矩形生成一条新区域（默认写新文字，字号随框高清，占框高约 72%） */
export function createRegionDraft(
  bbox: [number, number, number, number],
  page: number,
  id: string,
  text = ''
): PaperRegionOverride {
  const safeBbox = normalizeBbox(bbox, DEFAULT_REGION_BBOX)
  const fontSize = round3(clamp(safeBbox[3] * 0.72, MIN_REGION_FONT_SIZE, 0.12))
  return {
    id,
    mode: 'replace',
    text,
    page: Math.max(1, Math.round(page)),
    bbox: safeBbox,
    fontFamily: 'serif',
    fontSize,
    bold: false,
    align: 'center'
  }
}
