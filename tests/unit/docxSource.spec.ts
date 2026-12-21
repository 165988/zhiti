import { describe, expect, it } from 'vitest'
import { describeDocxError, renderDocxSource } from '../../src/utils/docxSource'

describe('docxSource', () => {
  it('把损坏、加密、结构异常的 Word 报错翻译成可读提示', () => {
    expect(describeDocxError(new Error("Can't find end of central directory")).message).toContain('不是有效的 .docx')
    expect(describeDocxError(new Error('File is encrypted')).message).toContain('加密')
    expect(describeDocxError(new Error('parsererror: mismatched tag')).message).toContain('结构异常')
    expect(describeDocxError(new Error('自定义错误')).message).toBe('自定义错误')
  })

  it('对无效的 docx 字节抛出可读错误并清理离屏容器', async () => {
    const bytes = new TextEncoder().encode('not a zip file').buffer
    await expect(renderDocxSource(bytes)).rejects.toThrow(/docx|Word|zip|解析/i)
    expect(document.querySelector('.docx-source-host')).toBeNull()
  })
})
