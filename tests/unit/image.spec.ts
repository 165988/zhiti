import { describe, expect, it } from 'vitest'
import { dataUrlToBytes, mimeOf, sanitizeFileName } from '../../src/utils/image'

describe('image 工具', () => {
  it('从 dataURL 还原字节', () => {
    expect(Array.from(dataUrlToBytes('data:image/png;base64,AAEC'))).toEqual([0, 1, 2])
  })

  it('dataURL 缺少内容时返回空字节', () => {
    expect(dataUrlToBytes('data:image/png;base64,').length).toBe(0)
  })

  it('识别 PNG 与其余格式为 JPEG', () => {
    expect(mimeOf('data:image/png;base64,AAAA')).toBe('image/png')
    expect(mimeOf('data:image/jpeg;base64,AAAA')).toBe('image/jpeg')
    expect(mimeOf('data:image/webp;base64,AAAA')).toBe('image/jpeg')
  })

  it('文件名非法字符替换为下划线', () => {
    expect(sanitizeFileName('a/b:c*?"<>|d')).toBe('a_b_c______d')
    expect(sanitizeFileName('  初三物理  ')).toBe('初三物理')
  })

  it('空文件名有兜底', () => {
    expect(sanitizeFileName('')).toBe('未命名')
    expect(sanitizeFileName('   ')).toBe('未命名')
    expect(sanitizeFileName('///')).toBe('___')
  })
})
