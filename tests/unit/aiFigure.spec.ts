import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiRoute } from '../../src/ai/types'

const { chatMock } = vi.hoisted(() => ({ chatMock: vi.fn() }))
vi.mock('../../src/ai/client', () => ({ chat: chatMock }))

import { buildFigureMessages, extractFigurePayload, generateMathFigure } from '../../src/ai/figure'

const route: AiRoute = {
  provider: 'deepseek',
  displayName: 'DeepSeek',
  api: 'openai-completions',
  baseURL: 'https://api.example.com/v1',
  model: 'test-model',
  input: ['text'],
  apiKey: 'sk-test',
  temperature: 0.2
}

beforeEach(() => {
  chatMock.mockReset()
})

describe('extractFigurePayload', () => {
  it('解析 JSON 里的 svg 与 alt，支持代码块包裹', () => {
    const raw =
      '```json\n{"alt":"长方形示意图","svg":"<svg viewBox=\\"0 0 200 100\\"><rect width=\\"10\\" height=\\"10\\"/></svg>"}\n```'
    expect(extractFigurePayload(raw)).toEqual({
      svg: '<svg viewBox="0 0 200 100"><rect width="10" height="10"/></svg>',
      alt: '长方形示意图'
    })
  })

  it('直接返回 <svg> 或前后带解释文字时也能提取', () => {
    const raw = '这是图：<svg viewBox="0 0 100 50"><line x1="0" y1="0" x2="10" y2="10"/></svg> 请查收'
    expect(extractFigurePayload(raw).svg).toContain('<line')
  })

  it('没有图形时抛出可读错误', () => {
    expect(() => extractFigurePayload('抱歉，我无法画图')).toThrow(/没有返回可用的 SVG/)
    expect(() => extractFigurePayload('{"alt":"空的"}')).toThrow(/没有返回可用的 SVG/)
  })
})

describe('buildFigureMessages', () => {
  it('带上题目、要求与学段学科，要求为空时给默认作图要求', () => {
    const messages = buildFigureMessages({
      questionText: '一个长方形的长是 6 厘米，宽是 4 厘米。',
      requirement: '',
      subject: '数学',
      grade: '四年级'
    })
    expect(messages).toHaveLength(2)
    expect(messages[0].role).toBe('system')
    expect(messages[0].content).toContain('SVG')
    expect(messages[0].content).toContain('只输出一个 JSON 对象')
    const user = messages[1].content as string
    expect(user).toContain('学段学科：四年级数学')
    expect(user).toContain('题目：一个长方形的长是 6 厘米，宽是 4 厘米。')
    expect(user).toContain('作图要求：根据题目内容画出最关键的数学示意图')
  })

  it('过度长的题干与要求被截断，避免超出提示词预算', () => {
    const messages = buildFigureMessages({
      questionText: '长'.repeat(5000),
      requirement: '要'.repeat(1000)
    })
    const user = messages[1].content as string
    expect(user.length).toBeLessThan(2600)
    expect(user).toContain('作图要求：' + '要'.repeat(100))
  })
})

describe('generateMathFigure', () => {
  it('调用模型、解析 JSON 并净化 SVG 后返回尺寸', async () => {
    chatMock.mockResolvedValueOnce(
      '<svg viewBox="0 0 300 200" onload="evil()"><script>alert(1)</script><rect x="10" y="10" width="80" height="40"/></svg>'
    )
    const output = await generateMathFigure(route, {
      questionText: '画一个长方形',
      requirement: '长为 6 厘米，宽为 4 厘米'
    })
    expect(output.width).toBe(300)
    expect(output.height).toBe(200)
    expect(output.svg).toContain('<rect')
    expect(output.svg).not.toMatch(/script|onload/)
    expect(chatMock).toHaveBeenCalledTimes(1)
    const options = chatMock.mock.calls[0][2]
    expect(options).toMatchObject({ maxTokens: 2600, temperature: 0.2 })
  })

  it('AI 回复中没有可用图形时报错，不产出空图', async () => {
    chatMock.mockResolvedValueOnce('好的，这是图形：<svg viewBox="0 0 100 100"><script>x</script></svg>')
    await expect(generateMathFigure(route, { questionText: '数轴', requirement: '' })).rejects.toThrow(
      /没有可显示的图形/
    )
  })
})
