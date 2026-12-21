import { describe, expect, it } from 'vitest'
import { sanitizeSvgMarkup } from '../../src/utils/svgFigure'

describe('sanitizeSvgMarkup', () => {
  it('保留合法图形与文字，剔除脚本、外链、事件属性与不安全元素', () => {
    const raw = `<svg viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg" onload="alert(1)">
      <script>alert(1)</script>
      <foreignObject><div>外部内容</div></foreignObject>
      <a href="javascript:alert(1)"><circle cx="10" cy="10" r="3"/></a>
      <image href="https://evil.example/a.png"/>
      <rect x="10" y="10" width="80" height="40" stroke="#111" fill="none" onclick="evil()"/>
      <line x1="0" y1="50" x2="200" y2="50" style="stroke:red"/>
      <text x="50" y="80" font-size="16">6 厘米</text>
    </svg>`
    const clean = sanitizeSvgMarkup(raw)
    expect(clean.width).toBe(200)
    expect(clean.height).toBe(100)
    expect(clean.svg).toContain('viewBox="0 0 200 100"')
    expect(clean.svg).toContain('6 厘米')
    expect(clean.svg).toContain('<rect')
    expect(clean.svg).toContain('<line')
    expect(clean.svg).not.toMatch(/script|foreignObject|onload|onclick|javascript:|evil\.example|<image|<a[\s>]/i)
    expect(clean.svg).not.toContain('style=')
    expect(clean.svg).toContain('xmlns="http://www.w3.org/2000/svg"')
  })

  it('缺 viewBox 时用宽高补齐，缺少尺寸时给默认画布', () => {
    const withSize = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="10" height="10"/></svg>'
    )
    expect(withSize.width).toBe(320)
    expect(withSize.height).toBe(180)
    expect(withSize.svg).toContain('viewBox="0 0 320 180"')

    const bare = sanitizeSvgMarkup('<svg><circle cx="20" cy="20" r="10"/></svg>')
    expect(bare.width).toBe(480)
    expect(bare.height).toBe(320)
    expect(bare.svg).toContain('viewBox="0 0 480 320"')
  })

  it('超大画布按最长边等比缩到 1600 内，默认补中文字体', () => {
    const clean = sanitizeSvgMarkup(
      '<svg viewBox="0 0 4000 2000"><rect width="10" height="10"/><text x="1" y="1">标注</text></svg>'
    )
    expect(clean.width).toBe(1600)
    expect(clean.height).toBe(800)
    expect(clean.svg).toContain('viewBox="0 0 1600 800"')
    expect(clean.svg).toContain('font-family=')
  })

  it('非法内容与空图形抛出可读错误', () => {
    expect(() => sanitizeSvgMarkup('')).toThrow(/为空/)
    expect(() => sanitizeSvgMarkup('<div>不是 SVG</div>')).toThrow(/不是 SVG/)
    expect(() => sanitizeSvgMarkup('<svg viewBox="0 0 100 100"><script>alert(1)</script></svg>')).toThrow(
      /没有可显示的图形/
    )
    expect(() => sanitizeSvgMarkup('<svg viewBox="0 0 100 100"><rect')).toThrow(/不合法/)
  })

  it('只允许本地 url(#id) 引用，拒绝其它 url()', () => {
    const raw = `<svg viewBox="0 0 100 60" xmlns="http://www.w3.org/2000/svg">
      <defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="4" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z"/></marker></defs>
      <line x1="10" y1="30" x2="80" y2="30" stroke="#000" marker-end="url(#arrow)"/>
      <rect x="10" y="10" width="20" height="10" fill="url(https://evil.example/x)"/>
    </svg>`
    const clean = sanitizeSvgMarkup(raw)
    expect(clean.svg).toContain('marker-end="url(#arrow)"')
    expect(clean.svg).not.toContain('evil.example')
    expect(clean.svg).toContain('<marker')
  })
})
