import type { PaperSourceType } from '../types'

/**
 * 一份试卷由 1~N 个文件组成（PDF / Word / 图片可混合）：
 * 每个文件原样保存为一个条目，切题页顶部下拉在这些文件之间切换。
 *
 * 容器格式（避免与 PDF / docx / 图片包的魔数冲突）：
 *   "ZTI2"            4 字节 ASCII 魔数
 *   uint32 LE         清单 JSON 的字节长度
 *   清单 JSON          [{ name, kind, size }]，顺序即文件顺序
 *   各文件字节         按清单顺序依次拼接，不做任何加工
 */
const MAGIC = 'ZTI2'
const HEADER_SIZE = 8

export interface BundleEntry {
  name: string
  kind: PaperSourceType
  bytes: ArrayBuffer
}

interface ManifestItem {
  name: string
  kind: PaperSourceType
  size: number
}

export function packBundle(entries: BundleEntry[]): ArrayBuffer {
  const encoder = new TextEncoder()
  const manifest = encoder.encode(
    JSON.stringify(entries.map((entry) => ({ name: entry.name, kind: entry.kind, size: entry.bytes.byteLength })))
  )
  const total = HEADER_SIZE + manifest.byteLength + entries.reduce((sum, entry) => sum + entry.bytes.byteLength, 0)
  const out = new Uint8Array(total)
  out.set(encoder.encode(MAGIC), 0)
  new DataView(out.buffer).setUint32(4, manifest.byteLength, true)
  out.set(manifest, HEADER_SIZE)
  let offset = HEADER_SIZE + manifest.byteLength
  for (const entry of entries) {
    out.set(new Uint8Array(entry.bytes), offset)
    offset += entry.bytes.byteLength
  }
  return out.buffer
}

export function isBundle(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < HEADER_SIZE) return false
  const head = new Uint8Array(bytes, 0, 4)
  return head[0] === 0x5a && head[1] === 0x54 && head[2] === 0x49 && head[3] === 0x32
}

export function unpackBundle(bytes: ArrayBuffer): BundleEntry[] {
  if (!isBundle(bytes)) throw new Error('试卷文件已损坏，请重新导入')
  const manifestLength = new DataView(bytes).getUint32(4, true)
  const manifestEnd = HEADER_SIZE + manifestLength
  if (manifestEnd > bytes.byteLength) throw new Error('试卷文件已损坏，请重新导入')
  const manifest = JSON.parse(
    new TextDecoder().decode(new Uint8Array(bytes, HEADER_SIZE, manifestLength))
  ) as ManifestItem[]
  const entries: BundleEntry[] = []
  let offset = manifestEnd
  for (const item of manifest) {
    const end = offset + item.size
    if (end > bytes.byteLength) throw new Error('试卷文件已损坏，请重新导入')
    entries.push({ name: item.name, kind: item.kind, bytes: bytes.slice(offset, end) })
    offset = end
  }
  return entries
}
