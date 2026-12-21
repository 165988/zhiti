import { describe, expect, it } from 'vitest'
import { mergeContinuationLines } from '../../src/utils/reflow'
import type { ContentDoc, ContentNode } from '../../src/types'

const paragraph = (text: string, attrs: Record<string, unknown> = {}): ContentNode => ({
  type: 'paragraph',
  attrs,
  content: [{ type: 'text', text }]
})

const doc = (...content: ContentNode[]): ContentDoc => ({ type: 'doc', content })

function plainOf(node: ContentNode): string {
  return (node.content ?? []).map((child) => child.text ?? '').join('')
}

describe('mergeContinuationLines', () => {
  it('合并被源行截断的中文句子，并用词连接符避免出现空格', () => {
    const input = doc(paragraph('这是一个足够长的句子用来模拟被试卷排版截断'), paragraph('后继续写完的内容'))
    const result = mergeContinuationLines(input)

    expect(result.changed).toBe(true)
    expect(result.doc.content).toHaveLength(1)
    expect(plainOf(result.doc.content![0])).toContain('\u2060')
    expect(plainOf(result.doc.content![0]).replace(/\u2060/g, '')).toBe(
      '这是一个足够长的句子用来模拟被试卷排版截断后继续写完的内容'
    )
  })

  it('英文断行合并时补一个空格', () => {
    const input = doc(paragraph('This is a fairly long sentence that was'), paragraph('broken by layout'))
    const result = mergeContinuationLines(input)

    expect(result.changed).toBe(true)
    expect(plainOf(result.doc.content![0])).toContain('was broken')
  })

  it('上一段以句末标点结束时视为新段，不合并', () => {
    const input = doc(paragraph('这是完整的一句话，已经结束了。'), paragraph('这是下一段的内容'))
    expect(mergeContinuationLines(input)).toEqual({ doc: input, changed: false })
  })

  it('下一段是选项、小问或解析时不合并', () => {
    for (const next of ['A. 第一个选项', '（1）第一小问', '解析：如下', '第 2 题']) {
      const input = doc(paragraph('这是一个足够长且没有结束标点的句子'), paragraph(next))
      expect(mergeContinuationLines(input).changed, next).toBe(false)
    }
  })

  it('段落有段前距、对齐或字号差异时不合并', () => {
    const base = paragraph('这是一个足够长且没有结束标点的句子')
    expect(mergeContinuationLines(doc(base, paragraph('下一行', { gapBefore: 1 }))).changed).toBe(false)
    expect(mergeContinuationLines(doc(base, paragraph('下一行', { align: 'center' }))).changed).toBe(false)
    expect(mergeContinuationLines(doc(base, paragraph('下一行', { size: 'large' }))).changed).toBe(false)
  })

  it('上一段不以文字结尾（公式/图片）时不合并', () => {
    const math: ContentNode = {
      type: 'paragraph',
      content: [
        { type: 'text', text: '这是一个足够长的说明文字' },
        { type: 'mathInline', attrs: { latex: 'x^2' } }
      ]
    }
    expect(mergeContinuationLines(doc(math, paragraph('继续'))).changed).toBe(false)
  })

  it('单段文档原样返回', () => {
    const input = doc(paragraph('只有一个段落'))
    expect(mergeContinuationLines(input)).toEqual({ doc: input, changed: false })
  })

  it('连续多行会逐行合并成一段', () => {
    const input = doc(
      paragraph('第一行是一个足够长且没有结束标点的句子'),
      paragraph('第二行继续补充'),
      paragraph('第三行也继续补充')
    )
    const result = mergeContinuationLines(input)
    expect(result.doc.content).toHaveLength(1)
    expect(plainOf(result.doc.content![0]).replace(/\u2060/g, '')).toBe(
      '第一行是一个足够长且没有结束标点的句子第二行继续补充第三行也继续补充'
    )
  })
})
