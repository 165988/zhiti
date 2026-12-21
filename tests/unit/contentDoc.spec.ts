import { describe, expect, it } from 'vitest'
import { blocksToDoc, blocksToText, docToBlocks, solveRowLayout } from '../../src/utils/contentDoc'
import type { ContentDoc, ContentNode, RichBlock } from '../../src/types'

const paragraph = (text: string): ContentNode => ({
  type: 'paragraph',
  content: [{ type: 'text', text }]
})

describe('docToBlocks', () => {
  it('把连续段落合并成一个文字块，并保留换行', () => {
    const doc: ContentDoc = {
      type: 'doc',
      content: [paragraph('证明：'), paragraph('因为 $DE$ 平行于平面')]
    }
    expect(docToBlocks(doc)).toEqual([{ type: 'text', text: '证明：\n因为 $DE$ 平行于平面' }])
  })

  it('行内公式与独立公式都还原成 LaTeX 定界符', () => {
    const doc: ContentDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '设 ' },
            { type: 'mathInline', attrs: { latex: 'CC_1=2' } }
          ]
        },
        { type: 'mathBlock', attrs: { latex: 'a^2+b^2=c^2' } }
      ]
    }
    expect(blocksToText(docToBlocks(doc))).toBe('设 $CC_1=2$\n$$a^2+b^2=c^2$$')
  })

  it('图形按原位置变成图片块，并保留裁剪坐标与宽度', () => {
    const doc: ContentDoc = {
      type: 'doc',
      content: [
        paragraph('如图'),
        {
          type: 'figure',
          attrs: { src: 'data:image/png;base64,AAA', bbox: [0.1, 0.2, 0.3, 0.4], width: 0.5, align: 'left' }
        },
        paragraph('求证')
      ]
    }
    expect(docToBlocks(doc)).toEqual([
      { type: 'text', text: '如图' },
      {
        type: 'image',
        src: 'data:image/png;base64,AAA',
        bbox: [0.1, 0.2, 0.3, 0.4],
        width: 0.5,
        align: 'left',
        gapBefore: 1,
        unresolved: false
      },
      { type: 'text', text: '求证' }
    ])
  })
})

describe('blocksToDoc', () => {
  it('文本与文档来回转换不丢内容（含空行）', () => {
    const text = '设 $x=1$\n\n求证：$a=b$'
    const doc = blocksToDoc([{ type: 'text', text }])
    expect(blocksToText(docToBlocks(doc))).toBe(text)
  })

  it('整行 $$...$$ 存成独立公式节点，行内 $...$ 存成行内公式节点', () => {
    const doc = blocksToDoc([
      { type: 'text', text: '$$a^2$$' },
      { type: 'text', text: '设 $x$ 成立' }
    ])
    expect(doc.content?.[0]).toEqual({ type: 'mathBlock', attrs: { latex: 'a^2' } })
    expect(doc.content?.[1]).toEqual({
      type: 'paragraph',
      content: [
        { type: 'text', text: '设 ' },
        { type: 'mathInline', attrs: { latex: 'x' } },
        { type: 'text', text: ' 成立' }
      ]
    })
  })

  it('图片块变回图形节点，缺省字段补默认值', () => {
    const blocks: RichBlock[] = [{ type: 'image', bbox: [0, 0, 1, 1], width: 1, align: 'center' }]
    expect(blocksToDoc(blocks).content?.[0]).toEqual({
      type: 'figure',
      attrs: { src: '', bbox: [0, 0, 1, 1], unresolved: false, width: 1, align: 'center', gapBefore: 1 }
    })
  })
})

describe('solveRowLayout', () => {
  const GAP = 8
  /** 由平移量还原每张图的左右边界，便于断言不重叠、不越界 */
  function edges(widths: number[], shifts: number[]) {
    let cursor = 0
    return widths.map((width, index) => {
      const left = cursor + shifts[index]
      cursor += width + GAP
      return { left, right: left + width }
    })
  }

  it('没有拖动过时按顺序紧排，空余全部留在行尾', () => {
    const layout = solveRowLayout([300, 200], [0, 0], 700, GAP)
    expect(layout.span).toBe(700 - 300 - 200 - GAP)
    expect(layout.shifts).toEqual([0, 0])
    expect(layout.maxes).toEqual([0, layout.span])
  })

  it('左图往右拖会被右图挡住，不会重叠', () => {
    // 右图没挪动：左图没有可挪空间
    expect(solveRowLayout([300, 200], [1, 0], 700, GAP).shifts).toEqual([0, 0])
    // 右图先挪开 100px，左图最多跟到 100px
    const layout = solveRowLayout([300, 200], [1, 100 / 192], 700, GAP)
    expect(layout.shifts[0]).toBeCloseTo(100, 3)
    const boxes = edges([300, 200], layout.shifts)
    expect(boxes[0].right + GAP).toBeLessThanOrEqual(boxes[1].left + 0.001)
  })

  it('右图往左挪回去后，左图不会跟着越过右图', () => {
    const widths = [300, 200]
    const container = 700
    const moved = solveRowLayout(widths, [1, 1], container, GAP)
    const back = solveRowLayout(widths, [1, 0], container, GAP)
    const boxes = edges(widths, back.shifts)
    expect(boxes[0].right + GAP).toBeLessThanOrEqual(boxes[1].left + 0.001)
    expect(boxes[1].right).toBeLessThanOrEqual(container + 0.001)
    // 左图之前挪到的位置会被右图顶回来
    expect(back.shifts[0]).toBeLessThanOrEqual(moved.shifts[0] + 0.001)
  })

  it('三张图任意拖动都不重叠、不越出容器', () => {
    const widths = [200, 150, 120]
    const container = 700
    const combos = [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [1, 1, 1],
      [1, 0.5, 0],
      [0.2, 0.9, 0.4]
    ]
    for (const offsets of combos) {
      const layout = solveRowLayout(widths, offsets, container, GAP)
      const boxes = edges(widths, layout.shifts)
      expect(boxes[0].left).toBeGreaterThanOrEqual(-0.001)
      for (let index = 1; index < boxes.length; index += 1) {
        expect(boxes[index - 1].right + GAP).toBeLessThanOrEqual(boxes[index].left + 0.001)
      }
      expect(boxes[boxes.length - 1].right).toBeLessThanOrEqual(container + 0.001)
      // 每张图的可挪上限都不超过它实际需要的余量
      layout.maxes.forEach((max, index) => expect(max).toBeGreaterThanOrEqual(layout.shifts[index] - 0.001))
    }
  })

  it('整行放满时没有空余，谁都拖不动', () => {
    const layout = solveRowLayout([300, 200], [1, 1], 508, GAP)
    expect(layout.span).toBe(0)
    expect(layout.shifts).toEqual([0, 0])
    expect(layout.maxes).toEqual([0, 0])
  })

  it('offsetX 缺失或非法时按贴左处理', () => {
    const layout = solveRowLayout([300, 200], [Number.NaN, 5], 700, GAP)
    expect(layout.shifts).toEqual([0, layout.span])
  })
})
