import { repository } from '../services/repository'
import type { PaperSourceType, Region } from '../types'
import {
  cacheDocument,
  clearTextCache,
  disposeAllDocuments,
  disposeDocument,
  extractTextFromRegions,
  getPaperDocument,
  openPdfBytes,
  renderPageToCanvas
} from './pdf'
import { renderDocxSource, type RenderedDocx } from './docxSource'
import { convertDocxToPdf } from './docxConvert'
import { isImageFile, isImagePack, packImages, renderImageSource, type RenderedImages } from './imageSource'
import { isBundle, packBundle, unpackBundle, type BundleEntry } from './bundleSource'
import type { PDFDocumentProxy } from 'pdfjs-dist'

/** 试卷里的一个文件；页码是整份试卷内的全局页码 */
export interface PaperDocument {
  name: string
  kind: PaperSourceType
  pageCount: number
  /** 该文件第一页在整份试卷中的页码（从 1 开始） */
  firstPage: number
}

export interface PaperSource {
  kind: PaperSourceType
  pageCount: number
  documents: PaperDocument[]
  renderPage(pageNo: number, targetWidth: number): Promise<HTMLCanvasElement>
  extractText(regions: Region[]): Promise<string>
  dispose(): Promise<void>
}

export interface OpenedDocument {
  kind: PaperSourceType
  pageCount: number
  documents: PaperDocument[]
  /** 落盘用的容器字节，只有真正创建试卷时才打包 */
  buildBytes(): ArrayBuffer
  /** 导入成功并生成试卷后，用同一份解析结果预热缓存，避免重复解析 */
  cache(paperId: number): void
}

/** 单个文件内的局部源：页码从 1 开始，只在该文件内有效 */
export interface EntrySource {
  kind: PaperSourceType
  pageCount: number
  renderPage(pageNo: number, targetWidth: number): Promise<HTMLCanvasElement>
  extractText(regions: Region[]): Promise<string>
  dispose(): Promise<void>
}

const sources = new Map<number, Promise<PaperSource>>()
let entrySeq = 0

function singleDocumentSource(kind: PaperSourceType, pageCount: number, name: string): PaperDocument[] {
  return [{ name, kind, pageCount, firstPage: 1 }]
}

function wrapPdf(paperId: number, doc: Awaited<ReturnType<typeof getPaperDocument>>): PaperSource {
  return {
    kind: 'pdf',
    pageCount: doc.numPages,
    documents: singleDocumentSource('pdf', doc.numPages, '试卷'),
    renderPage: (pageNo, targetWidth) => renderPageToCanvas(doc, pageNo, targetWidth),
    extractText: (regions) => extractTextFromRegions(`${paperId}`, doc, regions),
    dispose: () => disposeDocument(paperId)
  }
}

function wrapDocx(rendered: RenderedDocx): PaperSource {
  return {
    kind: 'docx',
    pageCount: rendered.pageCount,
    documents: singleDocumentSource('docx', rendered.pageCount, '试卷'),
    renderPage: (pageNo, targetWidth) => rendered.renderPage(pageNo, targetWidth),
    extractText: (regions) => rendered.extractText(regions),
    dispose: async () => rendered.dispose()
  }
}

function wrapImages(rendered: RenderedImages): PaperSource {
  return {
    kind: 'image',
    pageCount: rendered.pageCount,
    documents: singleDocumentSource('image', rendered.pageCount, '试卷'),
    renderPage: (pageNo, targetWidth) => rendered.renderPage(pageNo, targetWidth),
    extractText: (regions) => rendered.extractText(regions),
    dispose: async () => rendered.dispose()
  }
}

function detectKind(bytes: ArrayBuffer, name?: string): PaperSourceType {
  if (isImagePack(bytes)) return 'image'
  const head = new Uint8Array(bytes.slice(0, 4))
  if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) return 'pdf'
  if (head[0] === 0x50 && head[1] === 0x4b) return 'docx'
  return /\.docx$/i.test(name ?? '') ? 'docx' : 'pdf'
}

export function isDocxFile(file: File): boolean {
  return (
    /\.docx$/i.test(file.name) ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  )
}

export function isPdfFile(file: File): boolean {
  return /\.pdf$/i.test(file.name) || file.type === 'application/pdf'
}

export { isImageFile }

/** 把一个文件条目解析成局部源；PDF 走 pdfjs，图片走图片包，Word 优先转 PDF */
async function openEntry(entry: BundleEntry): Promise<EntrySource> {
  if (entry.kind === 'image') {
    const rendered = renderImageSource(entry.bytes)
    return {
      kind: 'image',
      pageCount: rendered.pageCount,
      renderPage: (pageNo, width) => rendered.renderPage(pageNo, width),
      extractText: (regions) => rendered.extractText(regions),
      dispose: async () => rendered.dispose()
    }
  }
  if (entry.kind === 'docx') {
    // 走到这里说明转换已经试过并失败，直接退回 docx-preview，不再重复调用转换器
    const rendered = await renderDocxSource(entry.bytes)
    return {
      kind: 'docx',
      pageCount: rendered.pageCount,
      renderPage: (pageNo, width) => rendered.renderPage(pageNo, width),
      extractText: (regions) => rendered.extractText(regions),
      dispose: async () => rendered.dispose()
    }
  }
  return await openPdfEntry(await openPdfBytes(entry.bytes), `entry${++entrySeq}`)
}

function openPdfEntry(opened: { doc: PDFDocumentProxy; pageCount: number }, cacheKey: string): EntrySource {
  return {
    kind: 'pdf',
    pageCount: opened.pageCount,
    renderPage: (pageNo, width) => renderPageToCanvas(opened.doc, pageNo, width),
    extractText: (regions) => extractTextFromRegions(cacheKey, opened.doc, regions),
    dispose: async () => {
      clearTextCache(`${cacheKey}:`)
      await opened.doc.destroy().catch(() => undefined)
    }
  }
}

/** 一个已经解析好的文件：解析只做一次，后续增删文件不再重复解析 */
export interface PreparedEntry {
  name: string
  kind: PaperSourceType
  bytes: ArrayBuffer
  source: EntrySource
}

function describeEntries(items: PreparedEntry[]): { documents: PaperDocument[]; pageCount: number } {
  const documents: PaperDocument[] = []
  let firstPage = 1
  for (const item of items) {
    documents.push({ name: item.name, kind: item.source.kind, pageCount: item.source.pageCount, firstPage })
    firstPage += item.source.pageCount
  }
  return { documents, pageCount: firstPage - 1 }
}

/** 把已解析的文件按顺序拼成一份试卷：页码全局连续，下拉按文件切换 */
function composeSource(items: PreparedEntry[], documents: PaperDocument[], pageCount: number): PaperSource {
  function locate(pageNo: number): { source: EntrySource; localPage: number } {
    const clamped = Math.min(pageCount, Math.max(1, Math.round(pageNo)))
    let index = documents.findIndex((item) => clamped < item.firstPage + item.pageCount)
    if (index < 0) index = documents.length - 1
    return { source: items[index].source, localPage: clamped - documents[index].firstPage + 1 }
  }

  return {
    kind: documents.length > 1 ? 'mixed' : documents[0].kind,
    pageCount,
    documents,
    renderPage: (pageNo, targetWidth) => {
      const { source, localPage } = locate(pageNo)
      return source.renderPage(localPage, targetWidth)
    },
    async extractText(regions) {
      const ordered = [...regions].sort((a, b) => a.page - b.page || a.y - b.y)
      const blocks: string[] = []
      for (const region of ordered) {
        const { source, localPage } = locate(region.page)
        const text = await source.extractText([{ ...region, page: localPage }])
        if (text) blocks.push(text)
      }
      return blocks.join('\n\n')
    },
    async dispose() {
      await Promise.all(items.map((item) => item.source.dispose().catch(() => undefined)))
    }
  }
}

/** 解析单个文件（Word 需要转换，是唯一耗时的环节） */
export async function prepareEntry(file: File): Promise<PreparedEntry> {
  const entry = await buildEntry(file)
  return { name: entry.name, kind: entry.kind, bytes: entry.bytes, source: await openEntry(entry) }
}

export async function disposePreparedEntry(item: PreparedEntry): Promise<void> {
  await item.source.dispose().catch(() => undefined)
}

/** 由已解析的文件组成待导入的试卷；页数与下拉清单立即可得，不再触发任何解析 */
export function openPreparedEntries(items: PreparedEntry[]): OpenedDocument {
  if (!items.length) throw new Error('请先选择试卷文件')
  const { documents, pageCount } = describeEntries(items)
  let source: PaperSource | null = null
  return {
    kind: documents.length > 1 ? 'mixed' : documents[0].kind,
    pageCount,
    documents,
    buildBytes: () => packBundle(items.map((item) => ({ name: item.name, kind: item.kind, bytes: item.bytes }))),
    cache: (paperId) => {
      source ??= composeSource(items, documents, pageCount)
      sources.set(paperId, Promise.resolve(source))
    }
  }
}

/** 已落盘的试卷：逐个文件解析后拼成一份试卷 */
async function openBundleSource(entries: BundleEntry[]): Promise<PaperSource> {
  if (!entries.length) throw new Error('没有可显示的试卷文件')
  const items = await Promise.all(
    entries.map(async (entry) => ({
      name: entry.name,
      kind: entry.kind,
      bytes: entry.bytes,
      source: await openEntry(entry)
    }))
  )
  const { documents, pageCount } = describeEntries(items)
  return composeSource(items, documents, pageCount)
}

/** 把用户选中的文件转成可落盘的条目：Word 能转 PDF 就直接存转换结果，图片存成单张图片包 */
async function buildEntry(file: File): Promise<BundleEntry> {
  const bytes = await file.arrayBuffer()
  if (isImageFile(file)) {
    return {
      name: file.name,
      kind: 'image',
      bytes: packImages([{ name: file.name, mime: file.type, bytes }])
    }
  }
  if (isDocxFile(file)) {
    const converted = await convertDocxToPdf(bytes)
    return { name: file.name, kind: converted ? 'pdf' : 'docx', bytes: converted ?? bytes }
  }
  return { name: file.name, kind: 'pdf', bytes }
}

export async function getPaperSource(paperId: number): Promise<PaperSource> {
  const cached = sources.get(paperId)
  if (cached) return cached
  const promise = (async () => {
    const stored = await repository.readSource(paperId)
    if (!stored) throw new Error('找不到原始试卷文件，请重新导入该试卷')
    if (isBundle(stored)) return await openBundleSource(unpackBundle(stored))
    // 旧版试卷：整份试卷只有一个文件
    const kind = detectKind(stored)
    if (kind === 'image') return wrapImages(renderImageSource(stored))
    if (kind === 'docx') {
      const converted = await convertDocxToPdf(stored)
      if (converted) {
        try {
          const opened = await openPdfBytes(converted)
          cacheDocument(paperId, opened.doc)
          return wrapPdf(paperId, opened.doc)
        } catch {
          /* 转换结果不可用时退回 docx-preview */
        }
      }
      return wrapDocx(await renderDocxSource(stored))
    }
    return wrapPdf(paperId, await getPaperDocument(paperId))
  })()
  sources.set(paperId, promise)
  try {
    return await promise
  } catch (error) {
    sources.delete(paperId)
    throw error
  }
}

export async function disposePaperSource(paperId: number): Promise<void> {
  const cached = sources.get(paperId)
  sources.delete(paperId)
  if (!cached) return
  try {
    const source = await cached
    await source.dispose()
  } catch {
    /* 解析失败时无需释放 */
  }
}

/** 清空全部页面缓存（切换数据目录、清空题库时调用） */
export async function disposeAllSources(): Promise<void> {
  const cached = Array.from(sources.values())
  sources.clear()
  for (const item of cached) {
    try {
      const source = await item
      await source.dispose()
    } catch {
      /* ignore */
    }
  }
  await disposeAllDocuments()
}
