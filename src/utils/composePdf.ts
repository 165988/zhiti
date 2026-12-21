import { PAPER_FONT_FAMILY } from '../constants'
import {
  difficultyLabel,
  type ComposeExportOptions,
  type ComposeFontSize,
  type ComposePageSize,
  type ComposePaper,
  type ComposeSection,
  type ComposeVolume,
  type Question
} from '../types'
import { composeSerials, examInfoLine, formatScore, orderedVolumes, sectionScore } from './compose'
import { renderAnswerBlock, renderQuestionBlock } from './contentRender'
import { createTextCanvas, dataUrlToBytes, loadImage, sanitizeFileName } from './image'

const DPI = 200
const PX_PER_MM = DPI / 25.4
const INK = '#1a1a1a'
const MUTED = '#555555'
const FONT_FAMILY = PAPER_FONT_FAMILY

export interface ComposeProgress {
  /** 阶段说明（如「正在排版第 3/20 题」） */
  label?: string
  done: number
  total: number
}

export interface ComposeExportResult {
  blob: Blob
  filename: string
  warnings: string[]
}

export interface ComposeExportHooks {
  /** 题目来源标签（如「来源：期末试卷」），为空则跳过来源行 */
  sourceOf?: (questionId: number) => string
  onProgress?: (progress: ComposeProgress) => void
}

interface PageSpec {
  w: number
  h: number
  cols: 1 | 2
}

const PAGE_SPECS: Record<ComposePageSize, PageSpec> = {
  A4: { w: 210, h: 297, cols: 1 },
  '16K': { w: 195, h: 270, cols: 1 },
  A4_2COL: { w: 297, h: 210, cols: 2 },
  A3_2COL: { w: 420, h: 297, cols: 2 },
  B4_2COL: { w: 364, h: 257, cols: 2 },
  '8K_2COL': { w: 370, h: 260, cols: 2 }
}

const FONT_PT: Record<ComposeFontSize, number> = {
  wuhao: 10.5,
  xiaosi: 12,
  sihao: 14,
  sanhao: 16
}

const ptToPx = (pt: number) => (pt * DPI) / 72
const mmToPx = (mm: number) => Math.round(mm * PX_PER_MM)
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

interface Geometry {
  pageW: number
  pageH: number
  cols: 1 | 2
  marginX: number
  marginTop: number
  footerBand: number
  contentW: number
  colW: number
  colGap: number
  bottom: number
  /** 题号/分值的悬挂缩进（px） */
  gutter: number
  /** 题目正文宽度（canvas 目标宽度） */
  bodyWidth: number
  /** 渲染题目文档用的字号倍率（使显示字号贴近所选 pt） */
  fontScale: number
  /** 正文显示字号（px） */
  fontPx: number
  colX: (col: number) => number
}

function buildGeometry(options: ComposeExportOptions): Geometry {
  const spec = PAGE_SPECS[options.pageSize] ?? PAGE_SPECS.A4
  const pageW = mmToPx(spec.w)
  const pageH = mmToPx(spec.h)
  const marginMm = spec.cols === 2 ? 12 : 15
  const marginX = mmToPx(marginMm)
  const marginTop = mmToPx(14)
  const footerBand = mmToPx(11)
  const contentW = pageW - marginX * 2
  const colGap = spec.cols === 2 ? mmToPx(9) : 0
  const colW = Math.floor((contentW - colGap * (spec.cols - 1)) / spec.cols)
  const fontPt = FONT_PT[options.fontSize] ?? 12
  const fontPx = ptToPx(fontPt)
  const gutter = Math.min(Math.round(colW * 0.16), Math.round(fontPx * 5))
  const bodyWidth = colW - gutter
  // 题目文档以 764px 版心 + 15px 字号排版，放大到 bodyWidth 后的字号为 15 × scale × bodyWidth / 764
  const fontScale = clamp(fontPx / ((15 * bodyWidth) / 764), 0.5, 2.5)
  return {
    pageW,
    pageH,
    cols: spec.cols,
    marginX,
    marginTop,
    footerBand,
    contentW,
    colW,
    colGap,
    bottom: pageH - footerBand,
    gutter,
    bodyWidth,
    fontScale,
    fontPx,
    colX: (col: number) => marginX + col * (colW + colGap)
  }
}

interface FlowState {
  pages: HTMLCanvasElement[]
  page: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  pageIndex: number
  col: number
  /** 当前页正文顶（第 1 页卷头之后，后续页为页边距） */
  pageTop: number
  y: number
}

function createPageCanvas(geom: Geometry): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = geom.pageW
  canvas.height = geom.pageH
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, geom.pageW, geom.pageH)
  return { canvas, ctx }
}

function createFlow(geom: Geometry, paper: ComposePaper): FlowState {
  const { canvas, ctx } = createPageCanvas(geom)
  const headerBottom = drawHeader(ctx, paper, geom)
  const pageTop = Math.round(headerBottom + geom.fontPx * 0.5)
  return {
    pages: [canvas],
    page: canvas,
    ctx,
    pageIndex: 0,
    col: 0,
    pageTop,
    y: pageTop
  }
}

function nextColumn(state: FlowState, geom: Geometry): void {
  if (state.col + 1 < geom.cols) {
    state.col += 1
    state.y = state.pageTop
    return
  }
  const { canvas, ctx } = createPageCanvas(geom)
  state.pages.push(canvas)
  state.page = canvas
  state.ctx = ctx
  state.pageIndex = state.pages.length - 1
  state.col = 0
  state.pageTop = geom.marginTop
  state.y = geom.marginTop
}

/** 需要保证标题等小元素不在页底孤立：空间不足且当前列有内容时换栏 */
function ensureSpace(state: FlowState, geom: Geometry, height: number): void {
  if (state.y + height > geom.bottom && state.y > state.pageTop + 1) {
    nextColumn(state, geom)
  }
}

function textCanvas(
  text: string,
  width: number,
  fontSize: number,
  options: { bold?: boolean; color?: string; align?: 'left' | 'center'; lineHeight?: number } = {}
): HTMLCanvasElement {
  return createTextCanvas({
    text,
    width,
    fontSize,
    lineHeight: options.lineHeight ?? Math.round(fontSize * 1.55),
    color: options.color ?? INK,
    bold: options.bold,
    align: options.align,
    family: FONT_FAMILY
  })
}

/** 文本画布按行高生成可切分位置，供分栏/分页时安全切开 */
function lineBreaks(canvas: HTMLCanvasElement, lineHeight: number): number[] {
  const breaks: number[] = []
  for (let y = lineHeight + 4; y < canvas.height - 4; y += lineHeight) breaks.push(y)
  return breaks
}

function nextSliceHeight(breaks: number[], offset: number, capacity: number): number {
  const limit = offset + capacity
  let best = 0
  for (const value of breaks) {
    if (value <= offset + 4) continue
    if (value > limit) break
    best = value
  }
  return best > 0 ? best - offset : Math.max(1, Math.floor(capacity))
}

interface PlaceOptions {
  /** 首片左侧的题号/分值文字 */
  prefix?: string
  prefixPx?: number
  gutter?: number
  gapAfter?: number
}

/** 把一块 canvas 放入当前栏：放不下先换栏；仍放不下则按 breaks 切片跨栏/跨页 */
function placeBlock(
  state: FlowState,
  geom: Geometry,
  canvas: HTMLCanvasElement,
  breaks: number[],
  options: PlaceOptions = {}
): void {
  const gutter = options.gutter ?? 0
  const height = canvas.height
  const columnHeight = geom.bottom - geom.marginTop
  if (state.y + height > geom.bottom && state.y > state.pageTop + 1 && height <= columnHeight) {
    nextColumn(state, geom)
  }

  let offset = 0
  let first = true
  while (offset < height) {
    let capacity = geom.bottom - state.y
    if (capacity < Math.min(height - offset, geom.fontPx)) {
      nextColumn(state, geom)
      capacity = geom.bottom - state.y
    }
    const remaining = height - offset
    const sliceH = Math.min(remaining, remaining <= capacity ? remaining : nextSliceHeight(breaks, offset, capacity))
    const bodyX = geom.colX(state.col) + gutter
    if (options.prefix && first) {
      const prefixPx = options.prefixPx ?? geom.fontPx * 0.92
      state.ctx.fillStyle = INK
      state.ctx.font = `600 ${prefixPx}px ${FONT_FAMILY}`
      state.ctx.textBaseline = 'top'
      state.ctx.textAlign = 'left'
      state.ctx.fillText(options.prefix, geom.colX(state.col) + 1, state.y + prefixPx * 0.18)
    }
    state.ctx.drawImage(canvas, 0, offset, canvas.width, sliceH, bodyX, state.y, canvas.width, sliceH)
    state.y += sliceH
    offset += sliceH
    first = false
    if (offset < height) nextColumn(state, geom)
  }
  state.y += options.gapAfter ?? 0
}

/* ------------------------------------------------------------------ */
/* 卷头                                                                */
/* ------------------------------------------------------------------ */

function drawScoreTable(ctx: CanvasRenderingContext2D, paper: ComposePaper, geom: Geometry, top: number): number {
  const sections = orderedVolumes(paper)
    .flatMap((entry) => entry.sections)
    .filter((section) => paper.items.some((item) => item.sectionId === section.id))
  if (!sections.length) return top
  const rowH = Math.round(geom.fontPx * 1.9)
  const unitWeights = [1.3, ...sections.map(() => 1), 1]
  const totalUnits = unitWeights.reduce((sum, value) => sum + value, 0)
  const widths = unitWeights.map((unit) => (geom.contentW * unit) / totalUnits)
  const rows = [
    [
      '题号',
      ...sections.map(
        (section, index) =>
          section.title.match(/^\s*([一二三四五六七八九十]+|\d+)\s*[、.．]?/)?.[1] ?? String(index + 1)
      ),
      '总分'
    ],
    ['得分', ...sections.map(() => ''), '']
  ]
  ctx.save()
  ctx.strokeStyle = '#333333'
  ctx.lineWidth = Math.max(1.2, geom.fontPx * 0.045)
  ctx.fillStyle = INK
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `${Math.round(geom.fontPx * 0.92)}px ${FONT_FAMILY}`
  for (let row = 0; row < rows.length; row++) {
    let x = geom.marginX
    for (let col = 0; col < rows[row].length; col++) {
      const w = widths[col]
      const y = top + row * rowH
      ctx.strokeRect(x, y, w, rowH)
      const text = rows[row][col]
      if (text) ctx.fillText(text, x + w / 2, y + rowH / 2 + 1, w - 6)
      x += w
    }
  }
  ctx.restore()
  return top + rows.length * rowH
}

function drawHeader(ctx: CanvasRenderingContext2D, paper: ComposePaper, geom: Geometry): number {
  const flags = paper.flags
  const fontPx = geom.fontPx
  let y = geom.marginTop
  const draw = (
    text: string,
    options: { fontSize: number; bold?: boolean; align?: 'left' | 'center'; color?: string; gap?: number }
  ): void => {
    const value = text.trim()
    if (!value) return
    const lineHeight = Math.round(options.fontSize * 1.5)
    const canvas = textCanvas(value, geom.contentW, options.fontSize, {
      bold: options.bold,
      align: options.align,
      color: options.color,
      lineHeight
    })
    ctx.drawImage(canvas, geom.marginX, y)
    y += canvas.height + (options.gap ?? 2)
  }

  if (flags.secretMark && paper.secretMark.trim()) {
    draw(paper.secretMark, { fontSize: Math.round(fontPx * 0.92), bold: true, align: 'left', gap: 0 })
  }
  if (flags.mainTitle) {
    draw(paper.title || '试卷', {
      fontSize: Math.round(ptToPx(Math.max(16, FONT_PT[paper.options.fontSize] * 1.45))),
      bold: true,
      align: 'center',
      gap: 2
    })
  }
  if (flags.subTitle) {
    draw(paper.subtitle, { fontSize: Math.round(fontPx * 0.95), align: 'center', color: MUTED, gap: 2 })
  }
  if (flags.examInfo) {
    draw(examInfoLine(paper), { fontSize: Math.round(fontPx * 0.9), align: 'center', gap: 4 })
  }
  if (flags.studentInfo) {
    draw('姓名：____________　　班级：____________　　考号：____________', {
      fontSize: Math.round(fontPx * 0.95),
      align: 'center',
      gap: 6
    })
  }
  if (flags.scoreTable) {
    y = drawScoreTable(ctx, paper, geom, y + 4) + 8
  }
  if (flags.notice && paper.notice.trim()) {
    draw(`注意事项：\n${paper.notice.trim()}`, { fontSize: Math.round(fontPx * 0.88), color: MUTED, gap: 2 })
  }
  if (y > geom.marginTop + 4) {
    ctx.save()
    ctx.strokeStyle = '#9ca3af'
    ctx.lineWidth = Math.max(1, fontPx * 0.05)
    ctx.beginPath()
    ctx.moveTo(geom.marginX, y)
    ctx.lineTo(geom.marginX + geom.contentW, y)
    ctx.stroke()
    ctx.restore()
    y += Math.round(fontPx * 0.4)
  }
  return y
}

/* ------------------------------------------------------------------ */
/* 题目 / 答案块渲染                                                    */
/* ------------------------------------------------------------------ */

async function imageToCanvas(src: string, targetWidth: number): Promise<HTMLCanvasElement | null> {
  const image = await loadImage(src).catch(() => null)
  if (!image) return null
  const width = Math.max(1, Math.round(targetWidth))
  const height = Math.max(1, Math.round((image.naturalHeight * width) / image.naturalWidth))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(image, 0, 0, width, height)
  return canvas
}

interface AnswerPieces {
  blocks: { canvas: HTMLCanvasElement; breaks: number[] }[]
}

/** 组装一道题的答案区元素（字段文字 + 答案图/文字 + 解析文字） */
async function buildAnswerPieces(
  question: Question,
  paper: ComposePaper,
  geom: Geometry,
  hooks?: ComposeExportHooks
): Promise<AnswerPieces> {
  const fields = paper.options.answerFields
  const blocks: { canvas: HTMLCanvasElement; breaks: number[] }[] = []
  const pushText = (text: string, options: { color?: string; bold?: boolean; fontSize?: number } = {}): void => {
    const value = text.trim()
    if (!value) return
    const fontSize = options.fontSize ?? Math.round(geom.fontPx * 0.92)
    const lineHeight = Math.round(fontSize * 1.55)
    const canvas = textCanvas(value, geom.bodyWidth, fontSize, {
      color: options.color ?? INK,
      bold: options.bold,
      lineHeight
    })
    blocks.push({ canvas, breaks: lineBreaks(canvas, lineHeight) })
  }

  if (paper.options.sourcePosition === 'withAnswer' && hooks?.sourceOf) {
    const source = hooks.sourceOf(question.id)
    if (source) pushText(source, { color: MUTED })
  }
  if (fields.difficulty) pushText(`难度：${difficultyLabel(question.difficulty)}`)
  if (fields.knowledge && question.knowledge.length) pushText(`知识点：${question.knowledge.join('、')}`)
  if (fields.answer) {
    const rendered = await renderAnswerBlock(question, geom.bodyWidth, { fontScale: geom.fontScale })
    if (rendered.canvas && rendered.canvas.height > 0) {
      blocks.push({ canvas: rendered.canvas, breaks: rendered.breaks })
    } else if (question.answer.trim()) {
      pushText(`参考答案：${question.answer.trim()}`)
    }
  }
  if (fields.explanation && question.analysis.trim()) {
    pushText(`解析：${question.analysis.trim()}`, { color: MUTED })
  }
  return { blocks }
}

function prefixFor(serial: number, score: number): string {
  return `${serial}.（${formatScore(score)}分）`
}

/* ------------------------------------------------------------------ */
/* 导出 PDF                                                            */
/* ------------------------------------------------------------------ */

export async function exportComposePdf(
  paper: ComposePaper,
  questionMap: Map<number, Question>,
  hooks: ComposeExportHooks = {}
): Promise<ComposeExportResult> {
  const options = paper.options
  const geom = buildGeometry(options)
  const warnings: string[] = []
  const serials = composeSerials(paper)
  const state = createFlow(geom, paper)

  const totalItems = paper.items.length
  let processed = 0
  const report = (): void => {
    hooks.onProgress?.({ label: `正在排版 ${processed}/${totalItems} 题`, done: processed, total: totalItems })
  }

  const drawVolumeHeading = (volume: ComposeVolume): void => {
    if (!paper.flags.volumeSection || !volume.title.trim()) return
    const fontSize = Math.round(geom.fontPx * 1.12)
    const canvas = textCanvas(volume.title.trim(), geom.colW, fontSize, {
      bold: true,
      align: 'center',
      lineHeight: Math.round(fontSize * 1.6)
    })
    ensureSpace(state, geom, canvas.height + geom.fontPx * 2)
    state.ctx.drawImage(canvas, geom.colX(state.col), state.y)
    state.y += canvas.height
    if (volume.note.trim()) {
      const note = textCanvas(volume.note.trim(), geom.colW, Math.round(geom.fontPx * 0.9), {
        align: 'center',
        color: MUTED
      })
      ensureSpace(state, geom, note.height)
      state.ctx.drawImage(note, geom.colX(state.col), state.y)
      state.y += note.height
    }
    state.y += Math.round(geom.fontPx * 0.4)
  }

  const drawSectionHeading = (section: ComposeSection): void => {
    if (!paper.flags.sectionTitle && !paper.flags.sectionScoreArea) return
    const score = sectionScore(paper, section.id)
    const title = paper.flags.sectionTitle
      ? `${section.title.trim()}${score > 0 ? `（共 ${formatScore(score)} 分）` : ''}`
      : ''
    const headingSize = Math.round(geom.fontPx * 1.08)
    const titleCanvas = title
      ? textCanvas(title, geom.colW, headingSize, { bold: true, lineHeight: Math.round(headingSize * 1.55) })
      : null
    const scoreLine = paper.flags.sectionScoreArea
      ? textCanvas('评卷人：__________　　得分：__________', geom.colW, Math.round(geom.fontPx * 0.85), {
          color: MUTED
        })
      : null
    const needed = (titleCanvas?.height ?? 0) + (scoreLine?.height ?? 0) + geom.fontPx * 3
    ensureSpace(state, geom, needed)
    const x = geom.colX(state.col)
    if (titleCanvas) {
      state.ctx.drawImage(titleCanvas, x, state.y)
      state.y += titleCanvas.height
    }
    if (section.note.trim()) {
      const note = textCanvas(section.note.trim(), geom.colW, Math.round(geom.fontPx * 0.88), { color: MUTED })
      state.ctx.drawImage(note, x, state.y)
      state.y += note.height
    }
    if (scoreLine) {
      state.ctx.drawImage(scoreLine, x, state.y)
      state.y += scoreLine.height
    }
    state.y += Math.round(geom.fontPx * 0.2)
  }

  for (const { volume, sections } of orderedVolumes(paper)) {
    if (!sections.length) continue
    drawVolumeHeading(volume)
    for (const section of sections) {
      drawSectionHeading(section)
      const sectionItems = paper.items.filter((item) => item.sectionId === section.id)
      for (const item of sectionItems) {
        const serial = serials.get(item.questionId) ?? ++processed
        processed += 1
        report()
        const question = questionMap.get(item.questionId)
        if (!question) {
          warnings.push(`第 ${serial} 题的题目已不存在，已跳过`)
          continue
        }

        let breaks: number[] = []
        const rendered = await renderQuestionBlock(
          question,
          { showAnswer: false, fontScale: geom.fontScale },
          geom.bodyWidth
        )
        let blockCanvas: HTMLCanvasElement | null
        if (rendered.canvas && rendered.canvas.height > 0) {
          blockCanvas = rendered.canvas
          breaks = rendered.breaks
        } else {
          blockCanvas = await imageToCanvas(question.image, geom.bodyWidth)
          if (!blockCanvas) {
            warnings.push(`第 ${serial} 题排版失败且原图不可用，已跳过`)
            continue
          }
          warnings.push(`第 ${serial} 题未能按题目文档排版（${rendered.error || '排版失败'}），已改用题目原图`)
        }

        if (options.sourcePosition === 'beforeContent' && hooks.sourceOf) {
          const source = hooks.sourceOf(question.id)
          if (source) {
            const sourceCanvas = textCanvas(source, geom.bodyWidth, Math.round(geom.fontPx * 0.85), { color: MUTED })
            ensureSpace(state, geom, sourceCanvas.height)
            state.ctx.drawImage(sourceCanvas, geom.colX(state.col) + geom.gutter, state.y)
            state.y += sourceCanvas.height + 2
          }
        }

        placeBlock(state, geom, blockCanvas, breaks, {
          prefix: prefixFor(serial, item.score),
          prefixPx: Math.round(geom.fontPx * 0.92),
          gutter: geom.gutter,
          gapAfter: Math.round(geom.fontPx * 0.85)
        })

        if (options.answerPosition === 'afterQuestion') {
          const pieces = await buildAnswerPieces(question, paper, geom, hooks)
          let firstPiece = true
          for (const piece of pieces.blocks) {
            placeBlock(state, geom, piece.canvas, piece.breaks, {
              prefix: firstPiece ? '【答案】' : undefined,
              prefixPx: Math.round(geom.fontPx * 0.82),
              gutter: geom.gutter,
              gapAfter: Math.round(geom.fontPx * 0.25)
            })
            firstPiece = false
          }
          if (pieces.blocks.length) state.y += Math.round(geom.fontPx * 0.5)
        }
      }
    }
  }

  if (options.answerPosition === 'endOfPaper') {
    // 答案页单独起页
    nextColumn(state, geom)
    if (state.col !== 0) {
      // 双栏时 nextColumn 可能只换到第 2 栏，强制新起一页
      while (state.col !== 0) nextColumn(state, geom)
    }
    const headingSize = Math.round(geom.fontPx * 1.25)
    const heading = textCanvas('参考答案', geom.colW, headingSize, {
      bold: true,
      align: 'center',
      lineHeight: Math.round(headingSize * 1.6)
    })
    state.ctx.drawImage(heading, geom.colX(state.col), state.y)
    state.y += heading.height + Math.round(geom.fontPx * 0.4)
    for (const { sections } of orderedVolumes(paper)) {
      for (const section of sections) {
        for (const item of paper.items) {
          if (item.sectionId !== section.id) continue
          const question = questionMap.get(item.questionId)
          if (!question) continue
          const serial = serials.get(item.questionId) ?? 0
          const pieces = await buildAnswerPieces(question, paper, geom, hooks)
          let firstPiece = true
          for (const piece of pieces.blocks) {
            placeBlock(state, geom, piece.canvas, piece.breaks, {
              prefix: firstPiece ? `${serial}.` : undefined,
              prefixPx: Math.round(geom.fontPx * 0.92),
              gutter: geom.gutter,
              gapAfter: Math.round(geom.fontPx * 0.25)
            })
            firstPiece = false
          }
          if (!pieces.blocks.length) {
            const text = textCanvas(`${serial}.（无答案数据）`, geom.colW, Math.round(geom.fontPx * 0.9), {
              color: MUTED
            })
            ensureSpace(state, geom, text.height)
            state.ctx.drawImage(text, geom.colX(state.col), state.y)
            state.y += text.height
          }
          state.y += Math.round(geom.fontPx * 0.5)
        }
      }
    }
  }

  // 页脚页码
  const totalPages = state.pages.length
  state.pages.forEach((page, index) => {
    const ctx = page.getContext('2d')!
    ctx.fillStyle = MUTED
    ctx.font = `${Math.round(ptToPx(9))}px ${FONT_FAMILY}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(`第 ${index + 1} 页（共 ${totalPages} 页）`, geom.pageW / 2, geom.pageH - geom.footerBand / 2)
  })

  // 生成 PDF：每页按 JPEG 嵌入
  const { PDFDocument } = await import('pdf-lib')
  const pdf = await PDFDocument.create()
  pdf.setTitle(paper.title || '试卷')
  pdf.setCreator('知题')
  pdf.setProducer('知题')
  const ptW = (geom.pageW / PX_PER_MM) * (72 / 25.4)
  const ptH = (geom.pageH / PX_PER_MM) * (72 / 25.4)
  for (const page of state.pages) {
    const embedded = await pdf.embedJpg(dataUrlToBytes(page.toDataURL('image/jpeg', 0.92)))
    const pdfPage = pdf.addPage([ptW, ptH])
    pdfPage.drawImage(embedded, { x: 0, y: 0, width: ptW, height: ptH })
    page.width = 0
    page.height = 0
  }
  const bytes = await pdf.save()
  const fileName = sanitizeFileName(options.fileName.trim() || paper.title || '试卷')
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
    filename: `${fileName}.pdf`,
    warnings
  }
}
