import { describe, expect, it } from 'vitest'
import {
  DEFAULT_REGION_BBOX,
  DEFAULT_TITLE_BBOX,
  TITLE_REGION_ID,
  applyRegionOverride,
  applyRegionOverrides,
  createRegionDraft,
  effectivePaperTitle,
  isPaperRegionEditable,
  layoutRegionLines,
  normalizeLegacyTitleRegion,
  normalizeRegionList,
  normalizeRegionMap,
  normalizeRegionOverride,
  regionsOnPage
} from '../../src/utils/paperRegions'
import type { PaperRegionOverride } from '../../src/types'

/** 每个字符宽度等于字号：便于确定性地验证换行与缩字 */
const measure = (text: string, fontPx: number): number => Array.from(text).length * fontPx

function fakeCanvas(width = 800, height = 1000): { canvas: HTMLCanvasElement; calls: string[] } {
  const calls: string[] = []
  const ctx = {
    font: '',
    fillStyle: '',
    textBaseline: '',
    textAlign: '',
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    beginPath: () => {},
    rect: () => {},
    clip: () => {},
    fillRect: (...args: number[]) => calls.push(`fillRect:${args.map((n) => Math.round(n)).join(',')}`),
    fillText: (text: string) => calls.push(`fillText:${text}`),
    measureText: (text: string) => ({ width: Array.from(text).length * 16 })
  }
  const canvas = {
    width,
    height,
    getContext: () => ctx
  } as unknown as HTMLCanvasElement
  return { canvas, calls }
}

describe('region 归一化与判定', () => {
  it('replace 模式要求文字非空，blank 模式允许空文字', () => {
    expect(normalizeRegionOverride(null)).toBeNull()
    expect(normalizeRegionOverride('abc')).toBeNull()
    expect(normalizeRegionOverride({ text: '   ' })).toBeNull()
    expect(normalizeRegionOverride({ text: 123 })).toBeNull()
    expect(normalizeRegionOverride({ mode: 'blank' })).not.toBeNull()
    expect(normalizeRegionOverride({ mode: 'blank', text: '会被忽略' })).toMatchObject({ mode: 'blank', text: '' })
  })

  it('补齐默认值并把越界字段夹在合法范围内', () => {
    const normalized = normalizeRegionOverride({
      text: '  四年级数学期末测试卷  ',
      page: '2',
      bbox: [0.95, 0.98, 0.9, 0.9],
      fontFamily: 'sans',
      fontSize: 0.5,
      bold: false,
      align: 'right'
    })
    expect(normalized).not.toBeNull()
    const value = normalized as PaperRegionOverride
    expect(value.id).toBe('region-p2')
    expect(value.mode).toBe('replace')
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
    const value = normalizeRegionOverride({
      text: '区域文字',
      page: -3,
      bbox: 'bad',
      fontFamily: 'comic',
      fontSize: 0.001,
      align: 'justify'
    }) as PaperRegionOverride
    expect(value.page).toBe(1)
    expect(value.bbox).toEqual(DEFAULT_REGION_BBOX)
    expect(value.fontFamily).toBe('serif')
    expect(value.fontSize).toBe(0.02)
    expect(value.bold).toBe(false)
    expect(value.align).toBe('center')
  })

  it('旧大标题按标题默认样式迁移为 id=title 的一条区域', () => {
    const legacy = normalizeLegacyTitleRegion({ text: '旧标题', page: 1, bbox: [0.1, 0.05, 0.8, 0.12] })
    expect(legacy).not.toBeNull()
    expect(legacy as PaperRegionOverride).toMatchObject({
      id: TITLE_REGION_ID,
      mode: 'replace',
      text: '旧标题',
      bold: true,
      fontSize: 0.06
    })
    expect(normalizeLegacyTitleRegion({ text: '   ' })).toBeNull()
    // 旧数据缺 bbox 时用大标题默认区域
    expect(normalizeLegacyTitleRegion({ text: '只有文字' })?.bbox).toEqual(DEFAULT_TITLE_BBOX)
  })

  it('列表归一化：跳过非法项、去重 id，兼容旧版单条大标题对象', () => {
    const list = normalizeRegionList([
      { id: 'a', text: '第一处', page: 1 },
      { id: 'a', text: '重复 id', page: 1 },
      { id: 'b', mode: 'blank', page: 2 },
      { text: '   ' },
      null
    ])
    expect(list.map((item) => item.id)).toEqual(['a', 'a-2', 'b'])
    expect(list[2]).toMatchObject({ mode: 'blank', page: 2 })

    const legacy = normalizeRegionList({ text: '旧大标题' })
    expect(legacy).toHaveLength(1)
    expect(legacy[0]).toMatchObject({ id: TITLE_REGION_ID, bold: true, fontSize: 0.06 })
    expect(normalizeRegionList(null)).toEqual([])
  })

  it('映射归一化：同时接受新列表结构与旧版单条对象，跳过非法试卷 id', () => {
    const map = normalizeRegionMap({
      version: 1,
      overrides: {
        '3': [{ id: 'r1', text: '姓名' }],
        '4': { text: '旧标题' },
        '5': [{ text: '没有 id 的区域', mode: 'blank' }],
        bad: [{ text: '无关' }],
        '0': [{ text: '无关' }],
        '7': [{ text: '   ' }]
      }
    })
    expect(Object.keys(map).sort()).toEqual(['3', '4', '5'])
    expect(map[3][0].id).toBe('r1')
    expect(map[4][0].id).toBe(TITLE_REGION_ID)
    expect(map[5][0].mode).toBe('blank')
    expect(normalizeRegionMap(null)).toEqual({})
    expect(normalizeRegionMap([{ text: '数组不当作映射' }])).toEqual({})
  })

  it('只有 PDF、图片与混合试卷可以改区域，Word 不行', () => {
    expect(isPaperRegionEditable({ source_type: 'pdf' })).toBe(true)
    expect(isPaperRegionEditable({ source_type: 'image' })).toBe(true)
    expect(isPaperRegionEditable({ source_type: 'mixed' })).toBe(true)
    expect(isPaperRegionEditable({ source_type: undefined })).toBe(true)
    expect(isPaperRegionEditable({ source_type: 'docx' })).toBe(false)
  })

  it('有效标题优先用给定文字，否则用试卷名称', () => {
    expect(effectivePaperTitle({ title: '原试卷' }, '新标题')).toBe('新标题')
    expect(effectivePaperTitle({ title: '原试卷' })).toBe('原试卷')
    expect(effectivePaperTitle({ title: '原试卷' }, '  ')).toBe('原试卷')
  })
})

describe('layoutRegionLines 区域文字排版', () => {
  it('短文字保持起始字号且只有一行', () => {
    const layout = layoutRegionLines('期末测试卷', {
      maxWidth: 600,
      maxHeight: 200,
      baseFontPx: 60,
      measure
    })
    expect(layout.fontPx).toBe(60)
    expect(layout.lines).toEqual(['期末测试卷'])
  })

  it('超宽文字按字符换行', () => {
    const layout = layoutRegionLines('四年级第一学期数学期末综合测试卷', {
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
    const layout = layoutRegionLines('四年级第一学期数学期末综合测试卷（含参考答案）', {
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
    const layout = layoutRegionLines('第一行\n第二行', {
      maxWidth: 600,
      maxHeight: 200,
      baseFontPx: 40,
      measure
    })
    expect(layout.lines).toEqual(['第一行', '第二行'])
  })
})

describe('applyRegionOverride 绘制与分页', () => {
  it('空配置、空文字直接跳过，不访问 canvas', () => {
    const fakeCanvas = {} as HTMLCanvasElement
    expect(applyRegionOverride(fakeCanvas, null)).toBe(false)
    const empty = { ...({} as PaperRegionOverride), text: '   ' }
    expect(applyRegionOverride(fakeCanvas, empty)).toBe(false)
  })

  it('只在配置的页码生效', () => {
    const { canvas, calls } = fakeCanvas()
    const region: PaperRegionOverride = {
      id: 'r1',
      mode: 'replace',
      text: '姓名：张三',
      page: 2,
      bbox: [0.1, 0.2, 0.4, 0.08],
      fontFamily: 'serif',
      fontSize: 0.04,
      bold: false,
      align: 'center'
    }
    expect(applyRegionOverride(canvas, region, 1)).toBe(false)
    expect(calls).toEqual([])
    expect(applyRegionOverride(canvas, region, 2)).toBe(true)
    expect(calls).toContain('fillText:姓名：张三')
  })

  it('blank 模式只铺白底，不写文字', () => {
    const { canvas, calls } = fakeCanvas()
    const region: PaperRegionOverride = {
      id: 'r2',
      mode: 'blank',
      text: '',
      page: 1,
      bbox: [0.1, 0.1, 0.3, 0.05],
      fontFamily: 'serif',
      fontSize: 0.04,
      bold: false,
      align: 'center'
    }
    expect(applyRegionOverride(canvas, region, 1)).toBe(true)
    expect(calls.filter((call) => call.startsWith('fillRect:'))).toEqual(['fillRect:80,100,240,50'])
    expect(calls.some((call) => call.startsWith('fillText:'))).toBe(false)
  })

  it('多个区域按列表顺序依次叠加，只处理当前页', () => {
    const { canvas, calls } = fakeCanvas()
    const regions: PaperRegionOverride[] = [
      {
        id: 'a',
        mode: 'replace',
        text: '甲',
        page: 1,
        bbox: [0.1, 0.1, 0.3, 0.05],
        fontFamily: 'serif',
        fontSize: 0.04,
        bold: false,
        align: 'center'
      },
      {
        id: 'b',
        mode: 'blank',
        text: '',
        page: 2,
        bbox: [0.2, 0.2, 0.3, 0.05],
        fontFamily: 'serif',
        fontSize: 0.04,
        bold: false,
        align: 'center'
      },
      {
        id: 'c',
        mode: 'replace',
        text: '乙',
        page: 1,
        bbox: [0.5, 0.6, 0.3, 0.05],
        fontFamily: 'sans',
        fontSize: 0.04,
        bold: true,
        align: 'left'
      }
    ]
    expect(applyRegionOverrides(canvas, regions, 1)).toBe(2)
    expect(calls.filter((call) => call.startsWith('fillText:'))).toEqual(['fillText:甲', 'fillText:乙'])
    expect(regionsOnPage(regions, 2).map((item) => item.id)).toEqual(['b'])
    expect(regionsOnPage(regions, 3)).toEqual([])
  })
})

describe('createRegionDraft 新区域默认值', () => {
  it('按框高度推算默认字号并夹在合法范围', () => {
    const region = createRegionDraft([0.2, 0.3, 0.4, 0.1], 2, 'region-x')
    expect(region).toMatchObject({
      id: 'region-x',
      mode: 'replace',
      text: '',
      page: 2,
      fontFamily: 'serif',
      bold: false,
      align: 'center'
    })
    expect(region.fontSize).toBe(0.072)

    expect(createRegionDraft([0.2, 0.3, 0.4, 0.02], 1, 'tiny').fontSize).toBe(0.02)
    expect(createRegionDraft([0.2, 0.3, 0.4, 0.9], 1, 'huge').fontSize).toBe(0.12)
  })

  it('越界矩形也会被夹回页内', () => {
    const region = createRegionDraft([0.95, 0.98, 0.9, 0.9], 1, 'clamped')
    expect(region.bbox[0] + region.bbox[2]).toBeLessThanOrEqual(1)
    expect(region.bbox[1] + region.bbox[3]).toBeLessThanOrEqual(1)
  })
})
