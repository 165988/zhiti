import { arrayBufferToBase64 } from '../utils/base64'

/** 已解析的图片 dataURL 缓存（key → dataURL），LRU 限制内存 */
const mediaCache = new Map<string, string>()
/** 已上传的图片 dataURL → 媒体 key，避免重复保存时反复写盘 */
const uploadCache = new Map<string, string>()
const inflight = new Map<string, Promise<string>>()

const MEDIA_LIMIT = 120
const UPLOAD_LIMIT = 100

function touch(map: Map<string, string>, key: string): void {
  const value = map.get(key)
  if (value === undefined) return
  map.delete(key)
  map.set(key, value)
}

function trim(map: Map<string, string>, limit: number): void {
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function mimeForKey(key: string): string {
  if (key.endsWith('.png')) return 'image/png'
  if (key.endsWith('.webp')) return 'image/webp'
  return 'image/jpeg'
}

export function getCachedMedia(key: string): string | undefined {
  const value = mediaCache.get(key)
  if (value !== undefined) touch(mediaCache, key)
  return value
}

export function rememberMedia(key: string, dataUrl: string): void {
  mediaCache.set(key, dataUrl)
  trim(mediaCache, MEDIA_LIMIT)
}

export function getUploadedKey(dataUrl: string): string | undefined {
  const key = uploadCache.get(dataUrl)
  if (key !== undefined) touch(uploadCache, dataUrl)
  return key
}

export function rememberUpload(dataUrl: string, key: string): void {
  uploadCache.set(dataUrl, key)
  trim(uploadCache, UPLOAD_LIMIT)
}

/** 按 key 读取图片（带缓存与并发去重）；fetcher 由仓库层注入 */
export function loadMedia(key: string, fetcher: (key: string) => Promise<string>): Promise<string> {
  const cached = getCachedMedia(key)
  if (cached !== undefined) return Promise.resolve(cached)
  const pending = inflight.get(key)
  if (pending) return pending

  const task = fetcher(key)
    .then((dataUrl) => {
      rememberMedia(key, dataUrl)
      return dataUrl
    })
    .finally(() => {
      inflight.delete(key)
    })
  inflight.set(key, task)
  return task
}

export function splitDataUrl(dataUrl: string): { mime: string; base64: string } | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
  if (!match) return null
  return { mime: match[1], base64: match[2] }
}

export function arrayBufferToDataUrl(buffer: ArrayBuffer, mime: string): string {
  return `data:${mime};base64,${arrayBufferToBase64(buffer)}`
}

export function toArrayBuffer(value: ArrayBuffer | Uint8Array | number[]): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer
  }
  return new Uint8Array(value).buffer
}
