import { chat, type ChatMessage } from './client'
import type { AiRoute } from './types'
import { sanitizeSvgMarkup, type CleanSvg } from '../utils/svgFigure'

/**
 * AI 配图（数学示意图）：
 * 让文本模型直接产出严格受控的 SVG，再经本地校验净化后渲染成高清图片。
 * 相比文生图模型，代码生成的图能保证数量、角度、标注准确。
 */

export interface MathFigureRequest {
  /** 题干文字（可空） */
  questionText: string
  /** 老师填写的作图要求（可空，空时按题干自动推断） */
  requirement: string
  subject?: string
  grade?: string
}

export interface MathFigureOutput extends CleanSvg {
  /** 图的一句话说明 */
  alt: string
}

/** AI 配图插入题目图形块时传递的数据 */
export interface AiFigureInsertPayload {
  dataUrl: string
  alt: string
  width: number
  height: number
}

const SYSTEM_PROMPT = [
  '你是一位精通小学数学教学图示的制图专家。请根据题目或需求，写出精确、简洁、适合黑白打印的 SVG 数学示意图。',
  '必须遵守以下规则：',
  '1. 只输出一个 JSON 对象，格式为 {"alt":"一句话说明图形","svg":"<svg ...>...</svg>"}；不要输出任何解释，不要 Markdown 代码块。',
  '2. SVG 根元素必须带 xmlns="http://www.w3.org/2000/svg" 与 viewBox（如 viewBox="0 0 480 320"），宽高控制在 200~900 之间。',
  '3. 只允许使用这些元素：svg、g、defs、title、desc、line、rect、circle、ellipse、polyline、polygon、path、text、tspan、marker。',
  '4. 禁止 script、style、foreignObject、image、a、use、外链 URL、事件属性（onclick 等）、CSS url()。',
  '5. 画面为白底黑线：描边用 #1f2937、线宽 2~3，字体用 "Microsoft YaHei","SimSun",sans-serif，字号不小于 15，标注不要重叠、不要超出 viewBox。',
  '6. 几何关系必须精确：直角符号、等长记号、平行/垂直、角度、数量、单位与题目描述完全一致；比例要合理（如 6 厘米与 4 厘米按 3:2 绘制）。',
  '7. 图中只写必要标注（顶点字母、长度、数字、单位、类别名等），不要把题目正文抄进图里。',
  '8. 图形居中，四周留白 16~24 个单位；不要出现多余装饰、渐变、阴影或 emoji。'
].join('\n')

export function buildFigureMessages(input: MathFigureRequest): ChatMessage[] {
  const questionText = input.questionText.replace(/\s+/g, ' ').trim().slice(0, 1800)
  const requirement = input.requirement.trim().slice(0, 600)
  const context = [input.grade, input.subject].filter(Boolean).join('')
  const user = [
    context ? `学段学科：${context}` : '',
    questionText ? `题目：${questionText}` : '',
    `作图要求：${requirement || '根据题目内容画出最关键的数学示意图，只画题目涉及的图形与数量关系，不要画多余内容。'}`
  ]
    .filter(Boolean)
    .join('\n')
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user }
  ]
}

/** 从模型回复中提取 SVG：兼容 JSON 对象、代码块包裹或直接输出 <svg> */
export function extractFigurePayload(raw: string): { svg: string; alt: string } {
  const cleaned = raw
    .replace(/```(?:json|svg|xml)?/gi, '')
    .replace(/```/g, '')
    .trim()

  const tryObject = (candidate: string): { svg: string; alt: string } | null => {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>
      const svgValue = typeof parsed.svg === 'string' ? parsed.svg : typeof parsed.code === 'string' ? parsed.code : ''
      if (!svgValue.trim()) return null
      const alt = typeof parsed.alt === 'string' ? parsed.alt : typeof parsed.title === 'string' ? parsed.title : ''
      return { svg: svgValue.trim(), alt: alt.trim().slice(0, 80) }
    } catch {
      return null
    }
  }

  if (cleaned.startsWith('{')) {
    const direct = tryObject(cleaned)
    if (direct) return direct
  }
  const first = cleaned.indexOf('{')
  const last = cleaned.lastIndexOf('}')
  if (first >= 0 && last > first) {
    const embedded = tryObject(cleaned.slice(first, last + 1))
    if (embedded) return embedded
  }
  const svgMatch = cleaned.match(/<svg[\s\S]*?<\/svg>/i)
  if (svgMatch) return { svg: svgMatch[0], alt: '' }
  throw new Error('AI 没有返回可用的 SVG 图形，请重试或换一种描述')
}

/** 生成数学示意图：返回净化后的 SVG 与说明，图片渲染由调用方决定 */
export async function generateMathFigure(route: AiRoute, input: MathFigureRequest): Promise<MathFigureOutput> {
  const reply = await chat(route, buildFigureMessages(input), { maxTokens: 2600, temperature: 0.2 })
  const payload = extractFigurePayload(reply)
  const clean = sanitizeSvgMarkup(payload.svg)
  return { ...clean, alt: payload.alt || 'AI 生成示意图' }
}
