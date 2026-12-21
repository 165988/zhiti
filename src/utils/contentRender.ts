import { createApp, nextTick, type App } from 'vue'
import '../assets/katex.woff2.min.css'
import { loadHtmlToImage } from './htmlToImage'
import RichContent from '../components/RichContent.vue'
import type { ContentDoc, ContentNode, Question, RichBlock } from '../types'
import { PAPER_FONT_FAMILY } from '../constants'
import { loadImage } from './image'
import { hasContentDoc } from './layout'
import { blocksToText, docToBlocks } from './contentDoc'

const FONT_FAMILY = PAPER_FONT_FAMILY

/**
 * 题目文档页面的版式基准（QuestionPaperView 的 .paper-sheet）：
 * 纸张最大宽 860px、左右内边距各 48px，正文 15px / 行高 1.9。
 * 导出按同一套宽度与字号排版，再整体等比放大到目标尺寸，
 * 这样断行、公式大小、图片比例都与题目文档里看到的完全一致。
 */
const PAPER_WIDTH_PX = 764
const PAPER_FONT_PX = 15
const PAPER_LINE_HEIGHT = 1.9
const PAPER_COLOR = '#1a1a1a'

/** 单题图片准备上限 */
const RENDER_TIMEOUT_MS = 20000
/** 单题排版截图上限：宁可慢一点，也不要动不动就回退原图 */
const CAPTURE_TIMEOUT_MS = 90000
/** 图片加载等待上限 */
const IMAGE_WAIT_MS = 10000
/** 渲染前逐张校验/恢复图片的上限 */
const IMAGE_PREPARE_MS = 8000
/** 字体就绪等待上限 */
const FONT_READY_MS = 10000
/** 字体资源内联上限 */
const FONT_EMBED_MS = 30000
/** 浏览器 canvas 尺寸上限（留一点余量） */
const CANVAS_LIMIT = 16000
/** 导出图片的最大边长：足够 200DPI 排版，同时避免超大图片拖垮整张 SVG */
const MAX_FIGURE_PX = 1600

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function withTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    // ms 必须传下去：漏掉会让定时器变成 0 毫秒，任何等待都变成「立刻超时」
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([task, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

async function waitForEditor(root: HTMLElement): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if (root.querySelector('.rich-content')) return true
    await delay(16)
  }
  return false
}

async function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  if (!src) return null
  return withTimeout(loadImage(src), IMAGE_PREPARE_MS, '图片加载超时').catch(() => null)
}

/** 等待图片解码；已完成的图片直接放行，异常图片最多等 IMAGE_WAIT_MS */
async function waitImages(root: HTMLElement): Promise<void> {
  const images = Array.from(root.querySelectorAll('img'))
  await Promise.all(
    images.map(
      (img) =>
        new Promise<void>((resolve) => {
          if (img.complete) {
            resolve()
            return
          }
          const finish = () => {
            clearTimeout(timer)
            img.removeEventListener('load', finish)
            img.removeEventListener('error', finish)
            resolve()
          }
          const timer = setTimeout(finish, IMAGE_WAIT_MS)
          img.addEventListener('load', finish, { once: true })
          img.addEventListener('error', finish, { once: true })
        })
    )
  )
}

/** 等待图片节点全部挂到 DOM，再等待图片完成解码 */
async function settleImages(root: HTMLElement): Promise<void> {
  let lastCount = -1
  for (let i = 0; i < 12; i++) {
    const count = root.querySelectorAll('img').length
    if (count === lastCount) break
    lastCount = count
    await delay(25)
  }
  await waitImages(root)
}

function downscaleImage(image: HTMLImageElement): string {
  try {
    const scale = Math.min(1, MAX_FIGURE_PX / image.naturalWidth, MAX_FIGURE_PX / image.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.92)
  } catch {
    return ''
  }
}

/** 用原图 + 归一化 bbox 还原图形 */
function cropFigure(source: HTMLImageElement, bbox: unknown): string {
  if (!Array.isArray(bbox) || bbox.length < 4) return ''
  const [nx, ny, nw, nh] = bbox.slice(0, 4).map((value) => Number(value))
  if (![nx, ny, nw, nh].every((value) => Number.isFinite(value))) return ''
  if (nw <= 0.005 || nh <= 0.005) return ''
  const sx = Math.max(0, Math.round(nx * source.naturalWidth))
  const sy = Math.max(0, Math.round(ny * source.naturalHeight))
  const sw = Math.min(source.naturalWidth - sx, Math.round(nw * source.naturalWidth))
  const sh = Math.min(source.naturalHeight - sy, Math.round(nh * source.naturalHeight))
  if (sw < 8 || sh < 8) return ''
  try {
    const canvas = document.createElement('canvas')
    canvas.width = sw
    canvas.height = sh
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, sw, sh)
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh)
    return canvas.toDataURL('image/jpeg', 0.92)
  } catch {
    return ''
  }
}

/**
 * 渲染前整理图形节点：
 * 有效的图片按需降采样；加载失败的用原题图 + bbox 重新裁剪；仍无法还原的直接省略，避免出现占位块。
 */
async function prepareContent(question: Question): Promise<ContentDoc> {
  const doc = JSON.parse(JSON.stringify(question.content)) as ContentDoc
  const nodes = doc.content ?? []
  let sourceImage: HTMLImageElement | null = null
  const kept: ContentNode[] = []

  for (const node of nodes) {
    if (node.type !== 'figure') {
      kept.push(node)
      continue
    }

    const src = typeof node.attrs?.src === 'string' ? node.attrs.src : ''
    let image = src ? await loadImageSafe(src) : null
    let nextSrc = src

    if (!image) {
      if (!sourceImage) sourceImage = question.image ? await loadImageSafe(question.image) : null
      nextSrc = sourceImage ? cropFigure(sourceImage, node.attrs?.bbox) : ''
      image = nextSrc ? await loadImageSafe(nextSrc) : null
    }

    if (!image) continue

    if (image.naturalWidth > MAX_FIGURE_PX || image.naturalHeight > MAX_FIGURE_PX) {
      const scaled = downscaleImage(image)
      if (scaled) nextSrc = scaled
    }

    node.attrs = { ...(node.attrs ?? {}), src: nextSrc, unresolved: false }
    kept.push(node)
  }

  return { ...doc, content: kept }
}

/**
 * 答案区与题目文档一致：文字走 RichContent，图片块按 bbox 从答案原图裁成独立图片。
 * 裁不出来的图片块直接省略，避免导出里出现「图形区域未定位」占位。
 */
async function prepareAnswerBlocks(question: Question): Promise<RichBlock[]> {
  const blocks = question.answerBlocks?.length
    ? (JSON.parse(JSON.stringify(question.answerBlocks)) as RichBlock[])
    : question.answer.trim()
      ? ([{ type: 'text', text: question.answer }] as RichBlock[])
      : []
  if (!blocks.length) return []

  const imageBlocks = blocks.filter((block) => block.type === 'image')
  if (!imageBlocks.length) return blocks

  const source = question.answerImage ? await loadImageSafe(question.answerImage) : null
  const kept: RichBlock[] = []
  for (const block of blocks) {
    if (block.type !== 'image') {
      kept.push(block)
      continue
    }
    const src = source ? cropFigure(source, block.bbox) : ''
    if (!src) continue
    kept.push({ ...block, src, unresolved: false })
  }
  return kept
}

/** 兜底清理：只处理已确定损坏的图片，绝不在图片仍加载中时替换 */
function cleanupImages(root: HTMLElement): void {
  for (const img of Array.from(root.querySelectorAll('img'))) {
    if (!img.complete) continue
    if (img.naturalWidth === 0 || img.naturalHeight === 0) {
      const figure = img.closest('.figure-block, .figure-node')
      if (figure) figure.remove()
      else img.remove()
      continue
    }
    if (img.naturalWidth <= MAX_FIGURE_PX && img.naturalHeight <= MAX_FIGURE_PX) continue
    const scaled = downscaleImage(img)
    if (scaled) img.src = scaled
  }
}

/* ---------- 公式字体：必须真正内联，否则 SVG 里 KaTeX 会退回系统衬线体，与正文不一致 ---------- */

const fontCssCache = new Map<string, string>()
const fontCssPending = new Map<string, Promise<string>>()

/** 用公式实际用到的字体家族做缓存键，避免每道题重复内联字体 */
function fontCssKey(root: HTMLElement): string {
  const families = new Set<string>()
  root.querySelectorAll<HTMLElement>('.katex, .katex *').forEach((element) => {
    const family = getComputedStyle(element).fontFamily
    if (!family) return
    family.split(',').forEach((name) => families.add(name.trim()))
  })
  return families.size ? Array.from(families).sort().join('|') : ''
}

/** 主动把公式用到的字体加载出来，避免首帧用回退字体渲染 */
async function ensureFonts(root: HTMLElement): Promise<void> {
  const families = new Set<string>()
  root.querySelectorAll<HTMLElement>('.katex, .katex *').forEach((element) => {
    const first = getComputedStyle(element)
      .fontFamily.split(',')[0]
      ?.trim()
      .replace(/^["']|["']$/g, '')
    if (first) families.add(first)
  })
  if (document.fonts?.load) {
    await Promise.all(
      Array.from(families).map((family) =>
        withTimeout(document.fonts.load(`16px "${family}"`), FONT_READY_MS, '字体加载超时').catch(() => undefined)
      )
    )
  }
  await withTimeout(Promise.resolve(document.fonts.ready), FONT_READY_MS, '字体加载超时').catch(() => undefined)
}

/** 公式字体内联 CSS（按字体家族缓存）；空结果不缓存，避免一次超时让后面所有题都丢掉公式字体 */
export async function fontEmbedCss(root: HTMLElement): Promise<string> {
  const key = fontCssKey(root)
  if (!key) return ''
  const cached = fontCssCache.get(key)
  if (cached) return cached
  const pending = fontCssPending.get(key)
  if (pending) return pending

  const { getFontEmbedCSS } = await loadHtmlToImage()
  const task = withTimeout(getFontEmbedCSS(root, { preferredFontFormat: 'woff2' }), FONT_EMBED_MS, '公式字体加载超时')
    .then((css) => css || '')
    .catch(() => '')
    .then((css) => {
      fontCssPending.delete(key)
      if (css) fontCssCache.set(key, css)
      return css
    })
  fontCssPending.set(key, task)
  return task
}

/**
 * 收集可以安全切开的高度（canvas 像素）：文字行的下沿、图片块与独立公式块的下沿。
 * 导出分页时只在这些位置切，不会把一行文字或一个公式从中间劈开。
 */
function collectBreaks(root: HTMLElement, scale: number, heightPx: number): number[] {
  const top = root.getBoundingClientRect().top
  const breaks = new Set<number>()
  const push = (y: number) => {
    const value = Math.round((y - top) * scale)
    if (value > 4 && value < heightPx - 4) breaks.add(value)
  }

  root.querySelectorAll<HTMLElement>('.figure-block, .katex-display').forEach((element) => {
    for (const rect of element.getClientRects()) push(rect.bottom)
  })

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue
    range.selectNodeContents(node)
    for (const rect of range.getClientRects()) push(rect.bottom)
  }

  return Array.from(breaks).sort((a, b) => a - b)
}

/** 用 SVG 渲染结果生成 canvas；不用 html-to-image 的 toCanvas，避免其 decode 异常导致永不返回 */
async function captureCanvas(
  root: HTMLElement,
  scale: number
): Promise<{ canvas: HTMLCanvasElement; breaks: number[] }> {
  const fontEmbedCSS = await fontEmbedCss(root)
  const { toSvg } = await loadHtmlToImage()
  // 不传 includeStyleProperties：复制全部计算样式，导出与页面逐像素一致。
  // （实测整页 SVG 约 6MB、截图约 1 秒，可接受；只复制部分属性反而会让公式上下标错位。）
  const svg = await toSvg(root, { fontEmbedCSS, preferredFontFormat: 'woff2' })
  const image = await loadImage(svg)

  const width = Math.max(1, root.offsetWidth)
  const height = Math.max(1, root.offsetHeight)
  const safeScale = Math.min(scale, CANVAS_LIMIT / width, CANVAS_LIMIT / height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * safeScale))
  canvas.height = Math.max(1, Math.round(height * safeScale))
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return { canvas, breaks: collectBreaks(root, safeScale, canvas.height) }
}

/** 截图失败（多为偶发的字体/图片加载超时）时重试一次，尽量不要落到「回退原图」 */
async function captureWithRetry(
  root: HTMLElement,
  scale: number
): Promise<{ canvas: HTMLCanvasElement; breaks: number[] }> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await withTimeout(captureCanvas(root, scale), CAPTURE_TIMEOUT_MS, '题目渲染超时')
    } catch (error) {
      lastError = error
      await delay(300)
    }
  }
  throw lastError
}

export interface RenderQuestionResult {
  canvas: HTMLCanvasElement | null
  /** 可以安全切开的高度（canvas 像素，升序） */
  breaks: number[]
  error?: string
}

/** 题目文档渲染选项：showAnswer 为每题后附答案，fontScale 用于组卷字号（1 = 五号基准） */
export interface RenderBlockOptions {
  showAnswer?: boolean
  fontScale?: number
}

/** 创建离屏排版容器：固定 764px 版心宽度，字号按 fontScale 等比放大 */
function createRenderHost(fontScale: number): { sandbox: HTMLDivElement; host: HTMLDivElement; fontPx: number } {
  const safeScale = Math.min(2.5, Math.max(0.5, fontScale))
  const fontPx = PAPER_FONT_PX * safeScale
  const sandbox = document.createElement('div')
  sandbox.style.cssText = 'position:fixed;left:-30000px;top:0;width:0;height:0;overflow:visible;z-index:-1;'
  const host = document.createElement('div')
  host.style.cssText = [
    `width:${PAPER_WIDTH_PX}px`,
    'background:#ffffff',
    `color:${PAPER_COLOR}`,
    `font-family:${FONT_FAMILY}`,
    `font-size:${fontPx}px`,
    `line-height:${PAPER_LINE_HEIGHT}`,
    `--paper-base-size:${17 * safeScale}px`,
    '--paper-line-height:1.95'
  ].join(';')
  sandbox.appendChild(host)
  document.body.appendChild(sandbox)
  return { sandbox, host, fontPx }
}

/**
 * 按「题目文档」的版式把一道题渲染成高清图：
 * 先用与题目文档完全相同的宽度、字号、行高排版，再整体等比放大到 targetWidthPx。
 * 失败或超时返回 error 由调用方兜底。
 */
export async function renderQuestionBlock(
  question: Question,
  options: RenderBlockOptions,
  targetWidthPx: number
): Promise<RenderQuestionResult> {
  if (!hasContentDoc(question.content)) return { canvas: null, breaks: [], error: '没有可排版的题目文档内容' }

  const { sandbox, host, fontPx } = createRenderHost(options.fontScale ?? 1)
  const questionBody = document.createElement('div')
  questionBody.style.cssText = `font-size:${fontPx}px;line-height:${PAPER_LINE_HEIGHT};`
  host.appendChild(questionBody)

  const apps: App[] = []

  try {
    const content = await withTimeout(prepareContent(question), RENDER_TIMEOUT_MS, '题目图片准备超时').catch(
      () => question.content as ContentDoc
    )
    const blocks = docToBlocks(content)

    const questionApp = createApp(RichContent, {
      text: blocksToText(blocks),
      blocks,
      sourceImage: question.image,
      editable: false
    })
    questionApp.mount(questionBody)
    apps.push(questionApp)

    if (options.showAnswer) {
      const answerBlocks = await withTimeout(
        prepareAnswerBlocks(question),
        RENDER_TIMEOUT_MS,
        '答案图片准备超时'
      ).catch(() => [] as RichBlock[])
      if (answerBlocks.length) {
        const section = document.createElement('div')
        section.style.cssText = `margin-top:${fontPx * 2.2}px;padding-top:${fontPx * 0.9}px;border-top:1px dashed #cbd5e1;`

        const title = document.createElement('div')
        title.textContent = '参考答案'
        title.style.cssText = `font-size:${fontPx}px;font-weight:600;color:${PAPER_COLOR};margin-bottom:${fontPx * 0.3}px;`

        const answerBody = document.createElement('div')
        answerBody.style.cssText = `font-size:${fontPx}px;line-height:${PAPER_LINE_HEIGHT};color:${PAPER_COLOR};`

        section.append(title, answerBody)
        host.appendChild(section)

        const answerApp = createApp(RichContent, {
          text: blocksToText(answerBlocks),
          blocks: answerBlocks,
          sourceImage: question.answerImage ?? '',
          editable: false
        })
        answerApp.mount(answerBody)
        apps.push(answerApp)
      }
    }

    await nextTick()
    if (!(await waitForEditor(questionBody))) {
      return { canvas: null, breaks: [], error: '题目文档渲染初始化失败' }
    }

    await ensureFonts(host)
    await settleImages(host)
    cleanupImages(host)
    await settleImages(host)
    await nextTick()

    const scale = Math.max(0.1, targetWidthPx / PAPER_WIDTH_PX)
    const captured = await captureWithRetry(host, scale)
    return { canvas: captured.canvas, breaks: captured.breaks }
  } catch (error) {
    console.warn('[export] 题目文档渲染失败', question.id, error)
    return { canvas: null, breaks: [], error: (error as Error).message || '未知错误' }
  } finally {
    for (const app of apps) app.unmount()
    sandbox.remove()
  }
}

/**
 * 只渲染「参考答案」内容为高清图（组卷的题后答案 / 卷尾答案页使用）。
 * 与题目文档共用同一套答案块（文字 + LaTeX + 图片）渲染。
 */
export async function renderAnswerBlock(
  question: Question,
  targetWidthPx: number,
  options: { fontScale?: number } = {}
): Promise<RenderQuestionResult> {
  const { sandbox, host, fontPx } = createRenderHost(options.fontScale ?? 1)
  const answerBody = document.createElement('div')
  answerBody.style.cssText = `font-size:${fontPx}px;line-height:${PAPER_LINE_HEIGHT};color:${PAPER_COLOR};`
  host.appendChild(answerBody)
  const apps: App[] = []

  try {
    const answerBlocks = await withTimeout(prepareAnswerBlocks(question), RENDER_TIMEOUT_MS, '答案图片准备超时').catch(
      () => [] as RichBlock[]
    )
    if (!answerBlocks.length) return { canvas: null, breaks: [], error: '没有可排版的参考答案' }

    const answerApp = createApp(RichContent, {
      text: blocksToText(answerBlocks),
      blocks: answerBlocks,
      sourceImage: question.answerImage ?? '',
      editable: false
    })
    answerApp.mount(answerBody)
    apps.push(answerApp)

    await nextTick()
    if (!(await waitForEditor(answerBody))) {
      return { canvas: null, breaks: [], error: '答案文档渲染初始化失败' }
    }

    await ensureFonts(host)
    await settleImages(host)
    cleanupImages(host)
    await settleImages(host)
    await nextTick()

    const scale = Math.max(0.1, targetWidthPx / PAPER_WIDTH_PX)
    const captured = await captureWithRetry(host, scale)
    return { canvas: captured.canvas, breaks: captured.breaks }
  } catch (error) {
    console.warn('[export] 参考答案渲染失败', question.id, error)
    return { canvas: null, breaks: [], error: (error as Error).message || '未知错误' }
  } finally {
    for (const app of apps) app.unmount()
    sandbox.remove()
  }
}
