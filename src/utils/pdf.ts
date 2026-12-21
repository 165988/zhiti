import type { PDFDocumentProxy } from 'pdfjs-dist'
import { repository } from '../services/repository'
import type { Region } from '../types'

type PdfjsModule = typeof import('pdfjs-dist')
let pdfjsPending: Promise<PdfjsModule> | null = null

/** 按需加载 pdfjs（含 worker 地址）：启动时未打开 PDF 就不付出解析库的加载成本 */
function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsPending) {
    pdfjsPending = Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(
      ([pdfjsLib, worker]) => {
        pdfjsLib.GlobalWorkerOptions.workerSrc = worker.default
        return pdfjsLib
      }
    )
  }
  return pdfjsPending
}

const docCache = new Map<number, PDFDocumentProxy>()
/** 文本层缓存按字符串前缀分组：单文件试卷用试卷 id，多文件试卷用试卷 id + 文件序号 */
const textCache = new Map<string, TextFragment[]>()

export interface TextFragment {
  str: string
  x: number
  y: number
  w: number
  h: number
}

export interface OpenedPdf {
  doc: PDFDocumentProxy
  pageCount: number
  bytes: ArrayBuffer
}

/** 已有字节时直接解析 */
export async function openPdfBytes(bytes: ArrayBuffer): Promise<OpenedPdf> {
  const pdfjsLib = await loadPdfjs()
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) }).promise
  return { doc, pageCount: doc.numPages, bytes }
}

export async function getPaperDocument(paperId: number): Promise<PDFDocumentProxy> {
  const cached = docCache.get(paperId)
  if (cached) return cached
  const stored = await repository.readSource(paperId)
  if (!stored) throw new Error('找不到原始 PDF 文件，请重新导入该试卷')
  const pdfjsLib = await loadPdfjs()
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(stored.slice(0)) }).promise
  docCache.set(paperId, doc)
  return doc
}

export function cacheDocument(paperId: number, doc: PDFDocumentProxy): void {
  docCache.set(paperId, doc)
}

export async function disposeDocument(paperId: number): Promise<void> {
  const doc = docCache.get(paperId)
  docCache.delete(paperId)
  clearTextCache(`${paperId}:`)
  if (doc) await doc.destroy().catch(() => undefined)
}

/** 清空某个前缀下的文本层缓存（多文件试卷按文件分别清理） */
export function clearTextCache(prefix: string): void {
  textCache.forEach((_, key) => {
    if (key.startsWith(prefix)) textCache.delete(key)
  })
}

/** 清空全部 PDF 文档与文本层缓存（切换数据目录、清空题库时调用） */
export async function disposeAllDocuments(): Promise<void> {
  const docs = Array.from(docCache.values())
  docCache.clear()
  textCache.clear()
  await Promise.all(docs.map((doc) => doc.destroy().catch(() => undefined)))
}

export async function renderPageToCanvas(
  doc: PDFDocumentProxy,
  pageNo: number,
  targetWidth: number
): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageNo)
  const base = page.getViewport({ scale: 1 })
  const scale = Math.min(4, targetWidth / base.width)
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(viewport.width)
  canvas.height = Math.floor(viewport.height)
  const ctx = canvas.getContext('2d', { alpha: false })!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise
  return canvas
}

export async function getTextFragments(
  cacheKey: string,
  doc: PDFDocumentProxy,
  pageNo: number
): Promise<TextFragment[]> {
  const key = `${cacheKey}:${pageNo}`
  const cached = textCache.get(key)
  if (cached) return cached
  const pdfjsLib = await loadPdfjs()
  const page = await doc.getPage(pageNo)
  const viewport = page.getViewport({ scale: 1 })
  const content = await page.getTextContent()
  const frags: TextFragment[] = []
  for (const item of content.items) {
    if (!('str' in item) || !item.str || !item.str.trim()) continue
    const tr = pdfjsLib.Util.transform(viewport.transform, item.transform as number[])
    const h = Math.hypot(tr[2], tr[3]) || item.height || 10
    frags.push({
      str: item.str,
      x: tr[4] / viewport.width,
      y: tr[5] / viewport.height - (h * 0.8) / viewport.height,
      w: (item.width || 1) / viewport.width,
      h: h / viewport.height
    })
  }
  textCache.set(key, frags)
  return frags
}

function isAsciiWordBoundary(left: string, right: string): boolean {
  const a = left.slice(-1)
  const b = right.slice(0, 1)
  return /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b)
}

function insideFragment(frag: TextFragment, region: Region): boolean {
  const cx = frag.x + frag.w / 2
  const cy = frag.y + frag.h / 2
  return (
    cx >= region.x - 0.004 &&
    cx <= region.x + region.w + 0.004 &&
    cy >= region.y - 0.004 &&
    cy <= region.y + region.h + 0.004
  )
}

/** 把同一页的文字碎片按区域筛选并还原成按行排列的纯文本 */
export function fragmentsToRegionText(frags: TextFragment[], region: Region): string {
  const selected = frags.filter((f) => insideFragment(f, region)).sort((a, b) => a.y - b.y || a.x - b.x)
  if (!selected.length) return ''
  const lines: { y: number; parts: TextFragment[] }[] = []
  for (const frag of selected) {
    const last = lines[lines.length - 1]
    if (last && Math.abs(frag.y - last.y) < Math.max(frag.h * 0.7, 0.008)) {
      last.parts.push(frag)
    } else {
      lines.push({ y: frag.y, parts: [frag] })
    }
  }
  return lines
    .map((line) => {
      const parts = line.parts.sort((a, b) => a.x - b.x)
      return parts.reduce((acc, part, i) => {
        if (i === 0) return part.str
        return acc + (isAsciiWordBoundary(acc, part.str) ? ' ' : '') + part.str
      }, '')
    })
    .join('\n')
    .trim()
}

/** 从 PDF 文本层中按区域提取文字（数字版试卷首选） */
export async function extractTextFromRegions(
  cacheKey: string,
  doc: PDFDocumentProxy,
  regions: Region[]
): Promise<string> {
  const blocks: string[] = []
  const sorted = [...regions].sort((a, b) => a.page - b.page || a.y - b.y)
  for (const region of sorted) {
    const frags = await getTextFragments(cacheKey, doc, region.page)
    const text = fragmentsToRegionText(frags, region)
    if (text) blocks.push(text)
  }
  return blocks.join('\n\n')
}
