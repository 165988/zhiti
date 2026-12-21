import { loadHtmlToImage } from './htmlToImage'
import { fragmentsToRegionText, type TextFragment } from './pdf'
import type { Region } from '../types'

/** 光栅化倍率越高越清晰，内存也越大；页面缓存按最近使用保留 */
const RASTER_RATIO = 3
/** 单边像素上限：大幅面页面（A3 及以上、自定义纸张）按固定 3 倍会超出画布上限而失败 */
const MAX_RASTER_SIDE = 8192
const MAX_RASTER_CACHE = 2

interface DocxPage {
  element: HTMLElement
  width: number
  height: number
  fragments?: TextFragment[]
  canvas?: HTMLCanvasElement
}

export interface RenderedDocx {
  pageCount: number
  renderPage(pageNo: number, targetWidth: number): Promise<HTMLCanvasElement>
  extractText(regions: Region[]): Promise<string>
  dispose(): void
}

/** 直接采用 docx-preview 自己的分页结果：页面大小与排版按原文档保留，不再按高度二次切分 */
function collectPages(host: HTMLElement): DocxPage[] {
  const wrapper = host.querySelector<HTMLElement>('.docx-wrapper')
  if (!wrapper) return []
  return Array.from(wrapper.querySelectorAll<HTMLElement>(':scope > section.docx')).map((section) => {
    const rect = section.getBoundingClientRect()
    return { element: section, width: rect.width, height: rect.height }
  })
}

/** 等待页面内图片解码完成，避免光栅化时缺图 */
async function waitForImages(root: HTMLElement): Promise<void> {
  const images = Array.from(root.querySelectorAll('img'))
  await Promise.all(
    images.map(
      (img) =>
        new Promise<void>((resolve) => {
          if (img.complete) {
            resolve()
            return
          }
          img.addEventListener('load', () => resolve(), { once: true })
          img.addEventListener('error', () => resolve(), { once: true })
        })
    )
  )
}

/** 把 docx-preview / jszip 的原始报错翻译成用户能看懂的原因 */
export function describeDocxError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (/central directory|zip file|end of data|corrupt/i.test(message)) {
    return new Error('这不是有效的 .docx 文件；如果是从旧版 Word 保存的 .doc，请先另存为 .docx')
  }
  if (/encrypt|password/i.test(message)) return new Error('该 Word 文档已加密，暂不支持导入加密文档')
  if (/parsererror|xml/i.test(message)) return new Error('Word 文档结构异常，无法解析')
  return error instanceof Error ? error : new Error(message || 'Word 解析失败')
}

export async function renderDocxSource(bytes: ArrayBuffer): Promise<RenderedDocx> {
  const host = document.createElement('div')
  host.className = 'docx-source-host'
  host.style.cssText = 'position:fixed;left:-20000px;top:0;width:2400px;opacity:0;pointer-events:none;z-index:-1;'
  document.body.appendChild(host)
  try {
    const { renderAsync } = await import('docx-preview')
    await renderAsync(bytes, host, host, {
      breakPages: true,
      ignoreLastRenderedPageBreak: false,
      useBase64URL: true,
      inWrapper: true,
      renderHeaders: true,
      renderFooters: true
    })
    await document.fonts?.ready.catch(() => undefined)
    await waitForImages(host)
  } catch (error) {
    host.remove()
    throw describeDocxError(error)
  }

  const pages = collectPages(host)
  if (!pages.length) {
    host.remove()
    throw new Error('这个 Word 文件没有可显示的内容')
  }

  const rasterOrder: number[] = []

  async function fullCanvas(index: number): Promise<HTMLCanvasElement> {
    const page = pages[index]
    if (page.canvas) return page.canvas
    const { toCanvas } = await loadHtmlToImage()
    const side = Math.max(page.width, page.height)
    const pixelRatio = side > 0 ? Math.max(1, Math.min(RASTER_RATIO, MAX_RASTER_SIDE / side)) : RASTER_RATIO
    const canvas = await toCanvas(page.element, {
      pixelRatio,
      backgroundColor: '#ffffff'
    })
    page.canvas = canvas
    rasterOrder.push(index)
    while (rasterOrder.length > MAX_RASTER_CACHE) {
      const evicted = rasterOrder.shift()
      if (evicted != null) pages[evicted].canvas = undefined
    }
    return canvas
  }

  return {
    pageCount: pages.length,
    async renderPage(pageNo, targetWidth) {
      const index = Math.min(pages.length, Math.max(1, Math.round(pageNo))) - 1
      const page = pages[index]
      const full = await fullCanvas(index)
      const scale = Math.min(4, Math.max(0.4, targetWidth / page.width))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(page.width * scale))
      canvas.height = Math.max(1, Math.round(page.height * scale))
      const ctx = canvas.getContext('2d', { alpha: false })!
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(full, 0, 0, canvas.width, canvas.height)
      return canvas
    },
    async extractText(regions) {
      const blocks: string[] = []
      const ordered = [...regions].sort((a, b) => a.page - b.page || a.y - b.y)
      for (const region of ordered) {
        const page = pages[region.page - 1]
        if (!page) continue
        if (!page.fragments) page.fragments = collectFragments(page)
        const text = fragmentsToRegionText(page.fragments, region)
        if (text) blocks.push(text)
      }
      return blocks.join('\n\n')
    },
    dispose() {
      pages.forEach((page) => {
        page.canvas = undefined
        page.fragments = undefined
      })
      host.remove()
    }
  }
}

/** 从分页后的 DOM 里按字符量出文字框，坐标按页面尺寸归一化 */
function collectFragments(page: DocxPage): TextFragment[] {
  const pageRect = page.element.getBoundingClientRect()
  if (!pageRect.width || !pageRect.height) return []
  const fragments: TextFragment[] = []
  const walker = document.createTreeWalker(page.element, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent) return NodeFilter.FILTER_REJECT
      const tag = parent.tagName
      if (tag === 'SCRIPT' || tag === 'STYLE') return NodeFilter.FILTER_REJECT
      return node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    }
  })
  const range = document.createRange()
  let current: { str: string; left: number; top: number; right: number; bottom: number } | null = null

  const flush = () => {
    if (!current) return
    const text = current.str.replace(/\s+/g, ' ').trim()
    if (text) {
      fragments.push({
        str: text,
        x: (current.left - pageRect.left) / pageRect.width,
        y: (current.top - pageRect.top) / pageRect.height,
        w: (current.right - current.left) / pageRect.width,
        h: (current.bottom - current.top) / pageRect.height
      })
    }
    current = null
  }

  let node = walker.nextNode()
  while (node) {
    const text = node.textContent ?? ''
    for (let i = 0; i < text.length; i += 1) {
      const char = text[i]
      range.setStart(node, i)
      range.setEnd(node, i + 1)
      const rect = range.getClientRects()[0]
      if (!rect || rect.height === 0) continue
      if (char.trim() === '') {
        if (current && !current.str.endsWith(' ')) current.str += ' '
        if (current) current.right = Math.max(current.right, rect.right)
        continue
      }
      const sameLine =
        current &&
        Math.abs(rect.top - current.top) <= Math.max(2, rect.height * 0.4) &&
        rect.left >= current.right - 2 &&
        rect.left - current.right <= Math.max(6, rect.height * 0.8)
      if (sameLine && current) {
        current.str += char
        current.right = rect.right
        current.bottom = Math.max(current.bottom, rect.bottom)
      } else {
        flush()
        current = { str: char, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
      }
    }
    node = walker.nextNode()
  }
  flush()
  return fragments
}
