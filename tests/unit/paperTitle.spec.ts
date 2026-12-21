import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TITLE_BBOX,
  applyTitleOverride,
  effectivePaperTitle,
  isPaperTitleEditable,
  layoutTitleLines,
  normalizeTitleOverride,
  normalizeTitleOverrideMap
} from '../../src/utils/paperTitle'
import type { PaperTitleOverride } from '../../src/types'

/** 每个字符宽度等于字号：便于确定性地验证换行与缩字 */
const measure = (text: string, fontPx: number): number => Array.from(text).length * fontPx

describe('paperTitle 归一化与判定', () => {
  it('空文本或非对象返回 null', () => {
    expect(normalizeTitleOverride(null)).toBeNull()
    expect(normalizeTitleOverride('abc')).toBeNull()
    expect(normalizeTitleOverride({ text: '   ' })).toBeNull()
    expect(normalizeTitleOverride({ text: 123 })).toBeNull()
  })

  it('补齐默认值并把越界字段夹在合法范围内', () => {
    const normalized = normalizeTitleOverride({
      text: '  四年级数学期末测试卷  ',
      page: '2',
      bbox: [0.95, 0.98, 0.9, 0.9],
      fontFamily: 'sans',
      fontSize: 0.5,
      bold: false,
      align: 'right'
    })
    expect(normalized).not.toBeNull()
    const value = normalized as PaperTitleOverride
    expect(value.text).toBe('四年级数学期末测试卷')
    expect(value.page).toBe(2)
    expect(value.bbox[0] + value.bbox[2]).toBeLessThanOrEqual(1)
    expect(value.bbox[1] + value.bbox[3]).toBeLessThanOrEqual(1)
    expect(value.bbox[2]).toBeGreaterThanOrEqual(0.08)
    expect(value.bbox[3]).toBeGreaterThanOrEqual(0.02)
    expect(value.fontFamily).toBe('sans')
    expect(value.fontSize).toBe(0.2)
    expect(value.bold).toBe(false)
    expect(value.align).toBe('right')
  })

  it('非法枚举回落到默认值，字号下限生效', () => {
    const value = normalizeTitleOverride({
      text: '标题',
      page: -3,
      bbox: 'bad',
      fontFamily: 'comic',
      fontSize: 0.001,
      align: 'justify'
    }) as PaperTitleOverride
    expect(value.page).toBe(1)
    expect(value.bbox).toEqual(DEFAULT_TITLE_BBOX)
    expect(value.fontFamily).toBe('serif')
    expect(value.fontSize).toBe(0.02)
    expect(value.bold).toBe(true)
    expect(value.align).toBe('center')
  })

  it('读取替换表时兼容 { version, overrides } 形态并跳过非法项', () => {
    const map = normalizeTitleOverrideMap({
      version: 1,
      overrides: {
        '3': { text: '甲卷' },
        bad: { text: 'x' },
        '0': { text: 'x' },
        '7': { text: '' }
      }
    })
    expect(Object.keys(map)).toEqual(['3'])
    expect(map[3].text).toBe('甲卷')
    expect(map[3].bbox).toEqual(DEFAULT_TITLE_BBOX)

    expect(normalizeTitleOverrideMap({ '5': { text: '直接映射' } })[5].text).toBe('直接映射')
    expect(normalizeTitleOverrideMap(null)).toEqual({})
  })

  it('只有 PDF、图片与混合试卷可以改大标题，Word 不行', () => {
    expect(isPaperTitleEditable({ source_type: 'pdf' })).toBe(true)
    expect(isPaperTitleEditable({ source_type: 'image' })).toBe(true)
    expect(isPaperTitleEditable({ source_type: 'mixed' })).toBe(true)
    expect(isPaperTitleEditable({ source_type: undefined })).toBe(true)
    expect(isPaperTitleEditable({ source_type: 'docx' })).toBe(false)
  })

  it('有效大标题优先用替换文本，否则用试卷名称', () => {
    const override: PaperTitleOverride = {
      text: '新标题',
      page: 1,
      bbox: [...DEFAULT_TITLE_BBOX],
      fontFamily: 'serif',
      fontSize: 0.06,
      bold: true,
      align: 'center'
    }
    expect(effectivePaperTitle({ title: '原试卷' }, override)).toBe('新标题')
    expect(effectivePaperTitle({ title: '原试卷' }, null)).toBe('原试卷')
    expect(effectivePaperTitle({ title: '原试卷' }, { ...override, text: '  ' })).toBe('原试卷')
  })
})

describe('layoutTitleLines 大标题排版', () => {
  it('短标题保持起始字号且只有一行', () => {
    const layout = layoutTitleLines('期末测试卷', {
      maxWidth: 600,
      maxHeight: 200,
      baseFontPx: 60,
      measure
    })
    expect(layout.fontPx).toBe(60)
    expect(layout.lines).toEqual(['期末测试卷'])
  })

  it('超宽标题按字符换行', () => {
    const layout = layoutTitleLines('四年级第一学期数学期末综合测试卷', {
      maxWidth: 600,
      maxHeight: 300,
      baseFontPx: 60,
      measure
    })
    expect(layout.fontPx).toBe(60)
    expect(layout.lines.length).toBeGreaterThan(1)
    for (const line of layout.lines) expect(Array.from(line).length * layout.fontPx).toBeLessThanOrEqual(600)
    expect(layout.lines.join('')).toBe('四年级第一学期数学期末综合测试卷')
  })

  it('行数太多放不下时自动缩小字号，结果不超出区域高度', () => {
    const layout = layoutTitleLines('四年级第一学期数学期末综合测试卷（含参考答案）', {
      maxWidth: 600,
      maxHeight: 100,
      baseFontPx: 60,
      measure
    })
    expect(layout.fontPx).toBeLessThan(60)
    expect(layout.lines.length * layout.lineHeight).toBeLessThanOrEqual(100)
    expect(layout.lines.join('')).toBe('四年级第一学期数学期末综合测试卷（含参考答案）')
  })

  it('保留手动换行', () => {
    const layout = layoutTitleLines('第一行\n第二行', {
      maxWidth: 600,
      maxHeight: 200,
      baseFontPx: 40,
      measure
    })
    expect(layout.lines).toEqual(['第一行', '第二行'])
  })
})

describe('applyTitleOverride 防御行为', () => {
  it('空配置、空文本直接跳过，不访问 canvas', () => {
    const fakeCanvas = {} as HTMLCanvasElement
    expect(applyTitleOverride(fakeCanvas, null)).toBe(false)
    const empty = { ...({} as PaperTitleOverride), text: '   ' }
    expect(applyTitleOverride(fakeCanvas, empty)).toBe(false)
  })
})
