// pdf-lib / jszip 体积大且只在对应格式导出时用到：
// 在各自分支内动态 import，避免进入导出页就一次性加载重库
import { difficultyLabel, type ExportOptions, type Question } from '../types'
import { createTextCanvas, dataUrlToBytes, loadImage, mimeOf, sanitizeFileName } from './image'
import { renderQuestionBlock } from './contentRender'

const DPI = 200
const PX_PER_MM = DPI / 25.4
const PAGE_MM = {
  a4: { w: 210, h: 297 },
  letter: { w: 215.9, h: 279.4 }
}

const ptToPx = (pt: number) => (pt * DPI) / 72
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export interface ExportProgress {
  done: number
  total: number
}

export interface ExportResult {
  blob: Blob
  filename: string
  warnings: string[]
}

interface PageState {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  y: number
  hasContent: boolean
  hasBlock: boolean
}

interface RenderedBlock {
  canvas: HTMLCanvasElement
  /** 可以安全切开的高度（canvas 像素，升序） */
  breaks: number[]
  fallback: boolean
  reason: string
}

function createPage(pageW: number, pageH: number, margin: number): PageState {
  const canvas = document.createElement('canvas')
  canvas.width = pageW
  canvas.height = pageH
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, pageW, pageH)
  return { canvas, ctx, y: margin, hasContent: false, hasBlock: false }
}

function drawPageHeader(
  page: PageState,
  pageW: number,
  margin: number,
  contentW: number,
  options: ExportOptions
): void {
  const fontFamily = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif'
  const ctx = page.ctx
  if (options.title.trim()) {
    const titleCanvas = createTextCanvas({
      text: options.title.trim(),
      width: contentW,
      fontSize: ptToPx(19),
      lineHeight: ptToPx(26),
      bold: true,
      color: '#0f172a',
      align: 'center',
      family: fontFamily
    })
    ctx.drawImage(titleCanvas, margin, page.y)
    page.y += titleCanvas.height + 6
    page.hasContent = true
  }
  if (options.subtitle.trim()) {
    const subCanvas = createTextCanvas({
      text: options.subtitle.trim(),
      width: contentW,
      fontSize: ptToPx(11),
      lineHeight: ptToPx(16),
      color: '#64748b',
      align: 'center',
      family: fontFamily
    })
    ctx.drawImage(subCanvas, margin, page.y)
    page.y += subCanvas.height + 4
    page.hasContent = true
  }
  if (page.hasContent) {
    page.y += 8
    ctx.strokeStyle = '#cbd5e1'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(margin, page.y)
    ctx.lineTo(pageW - margin, page.y)
    ctx.stroke()
    page.y += ptToPx(16)
  }
}

/** 按目标宽度等比缩放原题图，作为渲染失败时的兜底 */
function imageToCanvas(image: HTMLImageElement, targetWidth: number): HTMLCanvasElement {
  const width = Math.max(1, Math.round(Math.min(targetWidth, image.naturalWidth)))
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

/**
 * 从 offset 起最多切多高：优先落在行/图片块的下沿，不会把文字或公式从中间劈开；
 * 一行都放不下时才按容量硬切。
 */
function nextSliceHeight(breaks: number[], offset: number, capacity: number): number {
  const limit = offset + capacity
  let best = 0
  for (const value of breaks) {
    if (value <= offset + 8) continue
    if (value > limit) break
    best = value
  }
  return best > 0 ? best - offset : Math.max(1, Math.floor(capacity))
}

/** 渲染一道题的排版块；失败时回退原图 */
async function renderBlock(question: Question, options: ExportOptions, widthPx: number): Promise<RenderedBlock | null> {
  const rendered = await renderQuestionBlock(question, options, widthPx)
  if (rendered.canvas) return { canvas: rendered.canvas, breaks: rendered.breaks, fallback: false, reason: '' }

  const image = await loadImage(question.image).catch(() => null)
  if (!image) return null
  const canvas = imageToCanvas(image, widthPx)
  return { canvas, breaks: [], fallback: true, reason: rendered.error || '排版失败' }
}

function baseName(options: ExportOptions): string {
  return sanitizeFileName(options.fileName || options.title || '试卷')
}

export async function exportPdf(
  questions: Question[],
  options: ExportOptions,
  onProgress?: (progress: ExportProgress) => void
): Promise<ExportResult> {
  const sizeMm = PAGE_MM[options.pageSize]
  const pageW = Math.round(sizeMm.w * PX_PER_MM)
  const pageH = Math.round(sizeMm.h * PX_PER_MM)
  const ptW = (sizeMm.w * 72) / 25.4
  const ptH = (sizeMm.h * 72) / 25.4
  const margin = Math.round(options.margin * PX_PER_MM)
  const contentW = pageW - margin * 2
  const contentBottom = pageH - margin
  const gutter = options.showNumber ? Math.round(ptToPx(12)) : 0
  const blockWidth = Math.max(1, Math.round((contentW - gutter) * clamp(options.scale, 0.4, 1)))

  const { PDFDocument } = await import('pdf-lib')
  const pdf = await PDFDocument.create()
  pdf.setTitle(options.title || '试卷')
  pdf.setCreator('知题')
  pdf.setProducer('知题')
  const warnings: string[] = []
  let current = createPage(pageW, pageH, margin)
  drawPageHeader(current, pageW, margin, contentW, options)

  async function flushPage(): Promise<void> {
    if (!current.hasContent) return
    const embedded = await pdf.embedJpg(dataUrlToBytes(current.canvas.toDataURL('image/jpeg', 0.92)))
    const page = pdf.addPage([ptW, ptH])
    page.drawImage(embedded, { x: 0, y: 0, width: ptW, height: ptH })
    current.canvas.width = 0
    current.canvas.height = 0
  }

  for (let i = 0; i < questions.length; i++) {
    const question = questions[i]
    onProgress?.({ done: i, total: questions.length })
    const block = await renderBlock(question, options, blockWidth)
    if (!block) {
      warnings.push(`第 ${i + 1} 题排版失败且原图不可用，已跳过`)
      onProgress?.({ done: i + 1, total: questions.length })
      continue
    }
    if (block.fallback) {
      warnings.push(`第 ${i + 1} 题未能按题目文档排版（${block.reason}），已改用题目原图，版式与题目文档不一致`)
    }

    const height = block.canvas.height
    if (current.hasBlock && (options.onePerPage || current.y + height > contentBottom)) {
      await flushPage()
      current = createPage(pageW, pageH, margin)
    }

    let offset = 0
    let firstSlice = true
    while (offset < height) {
      if (contentBottom - current.y < 20 && current.hasContent) {
        await flushPage()
        current = createPage(pageW, pageH, margin)
      }
      const sliceH = Math.min(height - offset, nextSliceHeight(block.breaks, offset, contentBottom - current.y))
      const x = margin + gutter
      if (firstSlice && options.showNumber) {
        current.ctx.fillStyle = '#0f172a'
        current.ctx.font = `600 ${ptToPx(11)}px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`
        current.ctx.textBaseline = 'top'
        current.ctx.textAlign = 'left'
        current.ctx.fillText(`${i + 1}.`, margin, current.y + 2)
      }
      current.ctx.drawImage(
        block.canvas,
        0,
        offset,
        block.canvas.width,
        sliceH,
        x,
        current.y,
        block.canvas.width,
        sliceH
      )
      current.y += sliceH
      current.hasContent = true
      current.hasBlock = true
      offset += sliceH
      firstSlice = false
      if (offset < height) {
        await flushPage()
        current = createPage(pageW, pageH, margin)
      }
    }

    current.y += ptToPx(18)
    block.canvas.width = 0
    block.canvas.height = 0
    onProgress?.({ done: i + 1, total: questions.length })
  }

  await flushPage()
  const bytes = await pdf.save()
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
    filename: `${baseName(options)}.pdf`,
    warnings
  }
}

export async function exportZip(questions: Question[], options: ExportOptions): Promise<ExportResult> {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  const manifest: Record<string, unknown>[] = []
  const lines: string[] = [options.title || '题目素材包', '']

  for (let i = 0; i < questions.length; i++) {
    const question = questions[i]
    if (!question.image) continue
    const name = `题目${String(i + 1).padStart(2, '0')}.jpg`
    const ext = mimeOf(question.image) === 'image/png' ? 'png' : 'jpg'
    const fileName = ext === 'png' ? name.replace('.jpg', '.png') : name
    zip.file(fileName, dataUrlToBytes(question.image))
    manifest.push({
      index: i + 1,
      image: fileName,
      question_type: question.question_type,
      difficulty: question.difficulty,
      knowledge: question.knowledge,
      text: question.text,
      answer: options.showAnswer ? question.answer : '',
      analysis: question.analysis
    })
    lines.push(
      `第 ${i + 1} 题【${question.question_type}｜${difficultyLabel(question.difficulty)}】${question.knowledge.length ? '｜' + question.knowledge.join('、') : ''}`
    )
    lines.push(question.text || '（暂无题干文字）')
    if (options.showAnswer) lines.push(`答案：${question.answer || '（未填写）'}`)
    lines.push('')
  }

  zip.file('题目清单.txt', lines.join('\r\n'))
  zip.file('questions.json', JSON.stringify(manifest, null, 2))
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  return { blob, filename: `${baseName(options)}-素材包.zip`, warnings: [] }
}

export type ExportFormat = 'pdf' | 'zip'

export const FORMAT_LABELS: Record<ExportFormat, string> = {
  pdf: 'PDF',
  zip: '素材包 ZIP'
}

export async function exportQuestions(
  format: ExportFormat,
  questions: Question[],
  options: ExportOptions,
  onProgress?: (progress: ExportProgress) => void
): Promise<ExportResult> {
  switch (format) {
    case 'pdf':
      return exportPdf(questions, options, onProgress)
    case 'zip':
      return exportZip(questions, options)
  }
}
