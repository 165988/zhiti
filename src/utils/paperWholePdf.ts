import type { Paper, PaperTitleOverride } from '../types'
import { dataUrlToBytes, sanitizeFileName } from './image'
import { applyTitleOverride, effectivePaperTitle } from './paperTitle'
import { getPaperSource } from './source'

/**
 * 整卷 PDF 导出（PDF / 扫描件）：
 * 按原卷页面逐页渲染后组装成 PDF，仅在配置的页码上叠加替换后的大标题，
 * 其余页面与内容保持原样。
 */

const RENDER_WIDTH = 1600
const PAGE_WIDTH_PT = 595.28

export interface PaperPdfProgress {
  page: number
  total: number
}

export interface PaperPdfHooks {
  onProgress?: (progress: PaperPdfProgress) => void
}

export interface PaperPdfResult {
  blob: Blob
  filename: string
  pageCount: number
  warnings: string[]
}

export function paperPdfFileName(paper: Paper, override?: PaperTitleOverride | null): string {
  const title = effectivePaperTitle(paper, override).trim() || '试卷'
  return `${sanitizeFileName(title)}.pdf`
}

export async function exportPaperWholePdf(
  paper: Paper,
  override: PaperTitleOverride | null,
  hooks: PaperPdfHooks = {}
): Promise<PaperPdfResult> {
  const source = await getPaperSource(paper.id)
  const total = source.pageCount
  if (!total) throw new Error('这份试卷没有可导出的页面')

  const warnings: string[] = []
  if (override && override.text.trim() && override.page > total) {
    warnings.push(`大标题配置在第 ${override.page} 页，但试卷只有 ${total} 页，未应用标题替换`)
  }

  const { PDFDocument } = await import('pdf-lib')
  const pdf = await PDFDocument.create()
  pdf.setTitle(effectivePaperTitle(paper, override) || '试卷')
  pdf.setCreator('知题')
  pdf.setProducer('知题')

  for (let pageNo = 1; pageNo <= total; pageNo += 1) {
    hooks.onProgress?.({ page: pageNo, total })
    let canvas: HTMLCanvasElement
    try {
      canvas = await source.renderPage(pageNo, RENDER_WIDTH)
    } catch (error) {
      throw new Error(`第 ${pageNo} 页渲染失败：${(error as Error).message || '未知错误'}`, { cause: error })
    }
    applyTitleOverride(canvas, override, pageNo)
    const embedded = await pdf.embedJpg(dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.9)))
    const width = PAGE_WIDTH_PT
    const height = Math.max(1, Math.round(width * (canvas.height / Math.max(1, canvas.width)) * 100) / 100)
    const page = pdf.addPage([width, height])
    page.drawImage(embedded, { x: 0, y: 0, width, height })
    canvas.width = 0
    canvas.height = 0
  }

  const bytes = await pdf.save()
  return {
    blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
    filename: paperPdfFileName(paper, override),
    pageCount: total,
    warnings
  }
}
