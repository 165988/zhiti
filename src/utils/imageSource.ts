import type { Region } from '../types'

/**
 * 多张图片组成的试卷：把用户选中的图片按顺序原样打包成一个文件保存，
 * 不做任何缩放、压缩或转码，切题页按原始尺寸逐张翻页展示。
 *
 * 容器格式（避免与 PDF / 压缩包的文件头魔数冲突）：
 *   "ZTI1"            4 字节 ASCII 魔数
 *   uint32 LE         清单 JSON 的字节长度
 *   清单 JSON          [{ name, mime, size }]，顺序即页序
 *   图片原始字节        按清单顺序依次拼接，不做任何加工
 */
const MAGIC = 'ZTI1'
const HEADER_SIZE = 8

/** 解码后的大图只保留最近用到的几张，避免一次导入几十张时内存暴涨 */
const MAX_DECODED_CACHE = 4
/** 与 PDF 渲染保持一致：最多放大 4 倍 */
const MAX_SCALE = 4

export interface ImageEntry {
  name: string
  mime: string
  bytes: ArrayBuffer
}

interface ManifestItem {
  name: string
  mime: string
  size: number
}

export function isImageFile(file: File): boolean {
  return /^image\//i.test(file.type) || /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)
}

/** 把多张图片按给定顺序打包成一个可直接落盘的 ArrayBuffer */
export function packImages(images: ImageEntry[]): ArrayBuffer {
  const encoder = new TextEncoder()
  const manifest = encoder.encode(
    JSON.stringify(images.map((image) => ({ name: image.name, mime: image.mime, size: image.bytes.byteLength })))
  )
  const total = HEADER_SIZE + manifest.byteLength + images.reduce((sum, image) => sum + image.bytes.byteLength, 0)
  const out = new Uint8Array(total)
  out.set(encoder.encode(MAGIC), 0)
  new DataView(out.buffer).setUint32(4, manifest.byteLength, true)
  out.set(manifest, HEADER_SIZE)
  let offset = HEADER_SIZE + manifest.byteLength
  for (const image of images) {
    out.set(new Uint8Array(image.bytes), offset)
    offset += image.bytes.byteLength
  }
  return out.buffer
}

export function isImagePack(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < HEADER_SIZE) return false
  const head = new Uint8Array(bytes, 0, 4)
  return head[0] === 0x5a && head[1] === 0x54 && head[2] === 0x49 && head[3] === 0x31
}

export function unpackImages(bytes: ArrayBuffer): ImageEntry[] {
  if (!isImagePack(bytes)) throw new Error('图片试卷文件已损坏，请重新导入')
  const manifestLength = new DataView(bytes).getUint32(4, true)
  const manifestEnd = HEADER_SIZE + manifestLength
  if (manifestEnd > bytes.byteLength) throw new Error('图片试卷文件已损坏，请重新导入')
  const manifest = JSON.parse(
    new TextDecoder().decode(new Uint8Array(bytes, HEADER_SIZE, manifestLength))
  ) as ManifestItem[]
  const images: ImageEntry[] = []
  let offset = manifestEnd
  for (const item of manifest) {
    const end = offset + item.size
    if (end > bytes.byteLength) throw new Error('图片试卷文件已损坏，请重新导入')
    images.push({ name: item.name, mime: item.mime, bytes: bytes.slice(offset, end) })
    offset = end
  }
  return images
}

export interface RenderedImages {
  pageCount: number
  renderPage(pageNo: number, targetWidth: number): Promise<HTMLCanvasElement>
  extractText(regions: Region[]): Promise<string>
  dispose(): void
}

export function renderImageSource(bytes: ArrayBuffer): RenderedImages {
  const images = unpackImages(bytes)
  if (!images.length) throw new Error('没有可显示的图片')
  const decoded = new Map<number, HTMLImageElement>()
  const objectUrls = new Map<number, string>()

  async function decode(index: number): Promise<HTMLImageElement> {
    const cached = decoded.get(index)
    if (cached) return cached
    const image = images[index]
    const url = URL.createObjectURL(new Blob([image.bytes], { type: image.mime || 'image/png' }))
    objectUrls.set(index, url)
    const element = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error(`第 ${index + 1} 张图片无法解码`))
      img.src = url
    })
    decoded.set(index, element)
    if (decoded.size > MAX_DECODED_CACHE) {
      const evicted = decoded.keys().next().value as number
      decoded.delete(evicted)
      const stale = objectUrls.get(evicted)
      if (stale) {
        URL.revokeObjectURL(stale)
        objectUrls.delete(evicted)
      }
    }
    return element
  }

  return {
    pageCount: images.length,
    async renderPage(pageNo, targetWidth) {
      const index = Math.min(images.length, Math.max(1, Math.round(pageNo))) - 1
      const img = await decode(index)
      const scale = Math.min(MAX_SCALE, targetWidth / img.naturalWidth)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      const ctx = canvas.getContext('2d', { alpha: false })!
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      return canvas
    },
    /** 图片没有文字层，题干文本统一交给 AI 识别 */
    async extractText() {
      return ''
    },
    dispose() {
      decoded.clear()
      objectUrls.forEach((url) => URL.revokeObjectURL(url))
      objectUrls.clear()
    }
  }
}
