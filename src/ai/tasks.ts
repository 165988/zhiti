import { normalizeNumberedList } from '../utils/text'
import { chat } from './client'
import type { AiRoute } from './types'

/**
 * 提示词任务：知识点推荐与题目理解。
 * 与传输层（client.ts）分离，便于单测提示词与解析，也避免设置页把提示词打进主包。
 */

function stripFence(text: string): string {
  return text
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim()
}

function questionPrompt(subject: string, grade: string, text: string, answerHint?: string): string {
  return [
    subject || grade ? `试卷信息：${[subject, grade].filter(Boolean).join(' / ')}` : '',
    '题目内容：',
    text.slice(0, 4000),
    answerHint ? `\n参考答案（如有）：${answerHint}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

/** AI 推荐知识点，返回知识点名称数组。 */
export async function recommendKnowledge(
  route: AiRoute,
  question: { text: string; subject: string; grade: string },
  existingNames: string[]
): Promise<string[]> {
  const content = await chat(
    route,
    [
      {
        role: 'system',
        content:
          '你是一位中小学教研专家。请依据题目内容推荐 2-4 个最贴切的知识点。优先使用候选知识点列表中的名称；若确实没有合适的，可补充简洁的新知识点名称（不超过 10 个字）。只返回 JSON 数组，例如 ["牛顿第二定律","受力分析"]，不要任何解释。'
      },
      {
        role: 'user',
        content: [
          questionPrompt(question.subject, question.grade, question.text),
          existingNames.length ? `候选知识点：${existingNames.slice(0, 80).join('、')}` : ''
        ]
          .filter(Boolean)
          .join('\n')
      }
    ],
    { maxTokens: 600 }
  )
  const cleaned = stripFence(content)
  const match = cleaned.match(/\[[\s\S]*\]/)
  if (match) {
    try {
      const parsed = JSON.parse(match[0])
      if (Array.isArray(parsed)) {
        return parsed
          .map((x) => String(x).trim())
          .filter(Boolean)
          .slice(0, 5)
      }
    } catch {
      /* fallthrough */
    }
  }
  return cleaned
    .split(/[，,、；;\n]/)
    .map((s) => s.replace(/["'[\]{}]/g, '').trim())
    .filter(Boolean)
    .slice(0, 4)
}

/** AI 生成参考答案：只输出答案本身，结果需人工核对。 */
export async function generateAnswer(
  route: AiRoute,
  question: { text: string; subject: string; grade: string }
): Promise<string> {
  const content = await chat(
    route,
    [
      {
        role: 'system',
        content: [
          '你是一位中小学教研专家。请为这道题写出参考答案。',
          '只输出答案本身：不要复述题目，不要写解题过程，不要任何开场白或说明。',
          '分小题作答时按题号逐行输出，选择题直接给选项字母。',
          '数学公式用 LaTeX：行内用 $...$ 包裹，独立公式用 $$...$$，不要写裸命令。'
        ].join('\n')
      },
      { role: 'user', content: questionPrompt(question.subject, question.grade, question.text) }
    ],
    { maxTokens: 1200 }
  )
  return stripFence(content)
}

/** AI 题目理解：考察模型、应用场景、解题思路。 */
export async function analyzeQuestion(
  route: AiRoute,
  question: { text: string; subject: string; grade: string; answer: string }
): Promise<string> {
  const content = await chat(
    route,
    [
      {
        role: 'system',
        content: [
          '你是一位中小学教研专家。请用简洁中文分析这道题，分三点作答：',
          '（1）考查的核心知识点；',
          '（2）涉及的情境/物理模型或应用场景；',
          '（3）解题的关键思路。',
          '编号必须写成完整的全角括号「（1）（2）（3）」，左右括号都要有，不要写成 1）或 (1 这种缺一半括号的形式，也不要用其他编号样式。',
          '数学公式用 LaTeX：行内用 $...$ 包裹，不要写裸命令。',
          '总字数控制在 250 字以内，不要复述题目原文。'
        ].join('\n')
      },
      { role: 'user', content: questionPrompt(question.subject, question.grade, question.text, question.answer) }
    ],
    { maxTokens: 800 }
  )
  return normalizeNumberedList(stripFence(content))
}
