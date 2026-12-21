import { loadImage } from './image'

/**
 * AI 生成的 SVG 示意图：在校验与净化后再转成高清 PNG，
 * 防止模型输出脚本 / 外链 / 事件属性等内容进入题目文档。
 */

/** 允许的元素白名单：仅基础几何图形、文字与本地箭头标记 */
const ALLOWED_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'title',
  'desc',
  'line',
  'rect',
  'circle',
  'ellipse',
  'polyline',
  'polygon',
  'path',
  'text',
  'tspan',
  'marker'
])

/** 允许的属性白名单（统一小写比较） */
const ALLOWED_ATTRS = new Set([
  'xmlns',
  'viewbox',
  'width',
  'height',
  'preserveaspectratio',
  'id',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'dx',
  'dy',
  'd',
  'points',
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'letter-spacing',
  'transform',
  'vector-effect',
  'markerwidth',
  'markerheight',
  'refx',
  'refy',
  'orient',
  'markerunits',
  'marker-start',
  'marker-mid',
  'marker-end',
  'offset',
  'stop-color',
  'stop-opacity'
])

export interface CleanSvg {
  /** 净化后的 SVG 源码（可直接作为 img 的 src 或 Blob 内容） */
  svg: string
  width: number
  height: number
}

const DEFAULT_FONT = '"Microsoft YaHei", "PingFang SC", "SimSun", sans-serif'
const ALLOWED_DRAWABLE = 'line,rect,circle,ellipse,polyline,polygon,path,text'
const LOCAL_URL = /^url\(\s*#[A-Za-z_][\w-]*\s*\)$/i

function safeAttributeValue(name: string, value: string): boolean {
  const trimmed = value.trim()
  if (/javascript:/i.test(trimmed)) return false
  if (/url\s*\(/i.test(trimmed)) return LOCAL_URL.test(trimmed)
  if (name === 'transform') return /^[\s0-9a-zA-Z.,()-]+$/.test(trimmed)
  if (name === 'd' || name === 'points') return !/[<>]/.test(trimmed)
  return true
}

function removeNode(node: Element): void {
  node.parentNode?.removeChild(node)
}

/** 递归清理：删掉白名单外的元素与属性（脚本、外链、事件、内联样式等） */
function cleanElement(element: Element): void {
  for (const child of Array.from(element.children)) {
    const tag = child.tagName.toLowerCase()
    if (!ALLOWED_TAGS.has(tag)) {
      removeNode(child)
      continue
    }
    for (const attr of Array.from(child.attributes)) {
      const name = attr.name.toLowerCase()
      const allowed = ALLOWED_ATTRS.has(name)
      if (!allowed || name.startsWith('on') || !safeAttributeValue(name, attr.value)) {
        child.removeAttribute(attr.name)
      }
    }
    cleanElement(child)
  }
}

interface ViewBox {
  minX: number
  minY: number
  width: number
  height: number
}

function parseViewBox(root: Element): ViewBox | null {
  const raw = root.getAttribute('viewBox') ?? ''
  const values = raw
    .trim()
    .split(/[\s,]+/)
    .map((value) => Number(value))
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) return null
  if (values[2] <= 0 || values[3] <= 0) return null
  return { minX: values[0], minY: values[1], width: values[2], height: values[3] }
}

/**
 * 校验并净化 AI 返回的 SVG：
 * - 必须是合法 SVG，且至少包含一个可绘制图元
 * - 强制具备 viewBox / 数字宽高 / 默认中文字体
 * - 剔除 script、foreignObject、image、事件属性、外链等
 */
export function sanitizeSvgMarkup(raw: string): CleanSvg {
  const source = raw.trim().replace(/^<\?xml[^>]*\?>\s*/i, '')
  if (!source) throw new Error('AI 返回的 SVG 内容为空，请重试')
  if (!/^<svg[\s>]/i.test(source)) throw new Error('AI 返回的不是 SVG 图形，请重试')

  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  const root = doc.documentElement
  if (!root || root.tagName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('AI 返回的 SVG 格式不合法，请重试')
  }

  // 根元素自身也按白名单清理，并保证非根命名空间声明仍保留
  for (const attr of Array.from(root.attributes)) {
    const name = attr.name.toLowerCase()
    if (name === 'xmlns' || name === 'xmlns:xlink') continue
    if (!ALLOWED_ATTRS.has(name) || name.startsWith('on') || !safeAttributeValue(name, attr.value)) {
      root.removeAttribute(attr.name)
    }
  }
  root.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  cleanElement(root)

  let viewBox = parseViewBox(root)
  if (!viewBox) {
    const width = Number.parseFloat(root.getAttribute('width') ?? '')
    const height = Number.parseFloat(root.getAttribute('height') ?? '')
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      viewBox = { minX: 0, minY: 0, width, height }
    } else {
      viewBox = { minX: 0, minY: 0, width: 480, height: 320 }
    }
  }
  // 数值宽高确保作为图片加载时有确定尺寸；限制极端值，避免渲染内存过大（保留 viewBox 原点偏移）
  const scale = Math.min(1, 1600 / Math.max(viewBox.width, viewBox.height))
  if (scale < 1) {
    viewBox = {
      minX: viewBox.minX,
      minY: viewBox.minY,
      width: Math.round(viewBox.width * scale),
      height: Math.round(viewBox.height * scale)
    }
  }
  const size = { width: viewBox.width, height: viewBox.height }
  root.setAttribute('viewBox', `${viewBox.minX} ${viewBox.minY} ${viewBox.width} ${viewBox.height}`)
  root.setAttribute('width', String(Math.round(size.width)))
  root.setAttribute('height', String(Math.round(size.height)))
  if (!root.getAttribute('font-family')) root.setAttribute('font-family', DEFAULT_FONT)

  if (!doc.querySelector(ALLOWED_DRAWABLE)) {
    throw new Error('AI 生成的 SVG 里没有可显示的图形，请换一种描述重试')
  }

  const svg = new XMLSerializer().serializeToString(root)
  return { svg, width: size.width, height: size.height }
}

/** 把净化后的 SVG 渲染为白底高清 PNG dataURL（供题目图形块插入并经 media 持久化） */
export async function svgToPngDataUrl(clean: CleanSvg, options: { maxWidth?: number } = {}): Promise<string> {
  const maxWidth = options.maxWidth ?? 1600
  const targetWidth = Math.min(maxWidth, Math.max(800, clean.width * 2))
  const width = Math.max(1, Math.round(targetWidth))
  const height = Math.max(1, Math.round((width * clean.height) / Math.max(1, clean.width)))

  const blob = new Blob([clean.svg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const image = await loadImage(url)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('当前环境无法渲染配图')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0, width, height)
    return canvas.toDataURL('image/png')
  } catch (error) {
    throw new Error('SVG 配图渲染失败：' + ((error as Error).message || '未知错误'), { cause: error })
  } finally {
    URL.revokeObjectURL(url)
  }
}
