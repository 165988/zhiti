import { describe, expect, it } from 'vitest'
import { isImagePack, packImages, unpackImages } from '../../src/utils/imageSource'

function entry(name: string, bytes: number[]): { name: string; mime: string; bytes: ArrayBuffer } {
  return { name, mime: 'image/png', bytes: new Uint8Array(bytes).buffer }
}

describe('图片试卷容器', () => {
  it('按顺序原样保存并还原每张图片', () => {
    const packed = packImages([entry('a.png', [1, 2, 3]), entry('b.png', [4, 5])])
    expect(isImagePack(packed)).toBe(true)

    const restored = unpackImages(packed)
    expect(restored.map((image) => image.name)).toEqual(['a.png', 'b.png'])
    expect(Array.from(new Uint8Array(restored[0].bytes))).toEqual([1, 2, 3])
    expect(Array.from(new Uint8Array(restored[1].bytes))).toEqual([4, 5])
    expect(restored[0].mime).toBe('image/png')
  })

  it('不会被误判成 PDF 或压缩包', () => {
    expect(isImagePack(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 0, 0, 0]).buffer)).toBe(false)
    expect(isImagePack(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0]).buffer)).toBe(false)
    expect(isImagePack(new Uint8Array([0x5a, 0x54, 0x49]).buffer)).toBe(false)
  })

  it('内容被截断时报错而不是读出脏数据', () => {
    const packed = packImages([entry('a.png', [1, 2, 3, 4, 5, 6])])
    expect(() => unpackImages(packed.slice(0, packed.byteLength - 3))).toThrow()
  })
})
