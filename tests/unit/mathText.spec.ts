import { describe, expect, it } from 'vitest'
import { escapeHtml, renderMathText } from '../../src/utils/mathText'

describe('escapeHtml', () => {
  it('转义 HTML 元字符', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  })
})

describe('renderMathText', () => {
  it('空文本返回空字符串', () => {
    expect(renderMathText('')).toBe('')
    expect(renderMathText('   ')).toBe('')
  })

  it('渲染行内公式与普通文字', () => {
    const html = renderMathText('已知 $x^2$ 求值')
    expect(html).toContain('katex')
    expect(html).toContain('已知')
    expect(html).not.toContain('$x^2$')
  })

  it('渲染独立公式', () => {
    const html = renderMathText('$$\\frac{1}{2}$$')
    expect(html).toContain('katex-display')
  })

  it('裸 LaTeX 整段会被识别为公式', () => {
    expect(renderMathText('\\frac{1}{2}')).toContain('katex')
  })

  it('中文混排中的裸 LaTeX 命令也能渲染', () => {
    const html = renderMathText('面积为 \\frac{1}{2} 平方米')
    expect(html).toContain('katex')
    expect(html).toContain('面积为')
    expect(html).toContain('平方米')
  })

  it('普通文本中的 HTML 被转义', () => {
    expect(renderMathText('<script>alert(1)</script>')).toContain('&lt;script&gt;')
    expect(renderMathText('<script>alert(1)</script>')).not.toContain('<script>')
  })

  it('无效公式不会抛错，按原文输出', () => {
    expect(() => renderMathText('$\\badcommand$')).not.toThrow()
    expect(renderMathText('$\\badcommand$')).toContain('\\badcommand')
    expect(renderMathText('$\\badcommand$')).not.toContain('katex-error')
  })

  it('保留行首编号并逐行渲染', () => {
    const html = renderMathText('1）第一点\n2）第二点')
    expect(html).toContain('1）')
    expect(html).toContain('<br>')
  })

  it('保留选项之间的连续空格与行首缩进', () => {
    expect(renderMathText('A. 1    B. 2')).toContain('&nbsp;&nbsp;&nbsp;&nbsp;')
    expect(renderMathText('    A. 1')).toContain('&nbsp;&nbsp;&nbsp;&nbsp;')
  })
})
