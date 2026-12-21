import { describe, expect, it } from 'vitest'
import { normalizeNumberedList } from '../../src/utils/text'

describe('normalizeNumberedList', () => {
  it('把常见半角/全角编号统一成完整的（n）', () => {
    const input = ['1）甲', '(2) 乙', '3、丙', '4. 丁', '  5) 戊'].join('\n')
    expect(normalizeNumberedList(input).split('\n')).toEqual([
      '（1）甲',
      '（2） 乙',
      '（3）丙',
      '（4）丁',
      '  （5） 戊'
    ])
  })

  it('已经是完整编号时保持不变', () => {
    expect(normalizeNumberedList('（1）已有编号')).toBe('（1）已有编号')
  })

  it('不把小数的后半段误判成编号', () => {
    expect(normalizeNumberedList('3.14 是圆周率')).toBe('3.14 是圆周率')
  })

  it('统一换行符并保留空行', () => {
    expect(normalizeNumberedList('1）甲\r\n\r\n2）乙')).toBe('（1）甲\n\n（2）乙')
  })
})
