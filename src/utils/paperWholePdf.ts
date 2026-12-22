import type { Paper, PaperRegionOverride } from '../types'
import { dataUrlToBytes, sanitizeFileName } from './image'
import { applyRegionOverrides, effectivePaperTitle, normalizeRegionList } from './paperRegions'
import { getPaperSource } from './source'

/**
 * 整卷 PDF 导出（PDF / 扫描件）：
 * 按原卷页面逐页渲染后组装成 PDF，仅在配置了区域替换的页面按配置叠加，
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

export function paperPdfFileName(paper: Paper): string {
  const title = effectivePaperTitle(paper).trim() || '试卷'
  return `${sanitizeFileName(title)}.pdf`
}

export async function exportPaperWholePdf(
  paper: Paper,
  regionOverrides: PaperRegionOverride[] | null | undefined,
  hooks: PaperPdfHooks = {}
): Promise<PaperPdfResult> {
  const source = await getPaperSource(paper.id)
  const total = source.pageCount
  if (!total) throw new Error('这份试卷没有可导出的页面')

  const regions = normalizeRegionList(regionOverrides ?? [])
  const warnings: string[] = []
  const outOfRange = [...new Set(regions.filter((region) => region.page > total).map((region) => region.page))]
  if (outOfRange.length) {
    warnings.push(`第 ${outOfRange.sort((a, b) => a - b).join('、')} 页配置了区域替换，但试卷只有 ${total} 页，未应用`)
  }

  const { PDFDocument } = await import('pdf-lib')
  const pdf = await PDFDocument.create()
  pdf.setTitle(effectivePaperTitle(paper) || '试卷')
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
    applyRegionOverrides(canvas, regions, pageNo)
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
    filename: paperPdfFileName(paper),
    pageCount: total,
    warnings
  }
}
