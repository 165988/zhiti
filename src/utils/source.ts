import { repository } from '../services/repository'
import type { PaperSourceType, Region } from '../types'
import {
  clearTextCache,
  disposeAllDocuments,
  disposeDocument,
  extractTextFromRegions,
  getPaperDocument,
  openPdfBytes,
  renderPageToCanvas
} from './pdf'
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

/** Word 导入已下线：旧试卷里的 docx 字节给出明确提示，而不是当成 PDF 解析 */
const LEGACY_DOCX_ERROR = '该试卷是 Word 导入的，Word 导入已不再支持，请删除后改用 PDF 重新导入'

export function isPdfFile(file: File): boolean {
  return /\.pdf$/i.test(file.name) || file.type === 'application/pdf'
}

export { isImageFile }

/** 把一个文件条目解析成局部源；PDF 走 pdfjs，图片走图片包 */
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
  // 清单是落盘的运行时数据，旧试卷里可能存着已下线的 Word 条目
  if ((entry.kind as string) === 'docx') throw new Error(LEGACY_DOCX_ERROR)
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

/** 解析单个文件 */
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

/** 把用户选中的文件转成可落盘的条目：图片存成单张图片包，其余按 PDF 原样保存 */
async function buildEntry(file: File): Promise<BundleEntry> {
  const bytes = await file.arrayBuffer()
  if (isImageFile(file)) {
    return {
      name: file.name,
      kind: 'image',
      bytes: packImages([{ name: file.name, mime: file.type, bytes }])
    }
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
    // 旧版试卷：整份试卷只有一个文件；zip 魔数说明是已下线的 Word
    const head = new Uint8Array(stored.slice(0, 4))
    if (head[0] === 0x50 && head[1] === 0x4b) throw new Error(LEGACY_DOCX_ERROR)
    if (isImagePack(stored)) return wrapImages(renderImageSource(stored))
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
