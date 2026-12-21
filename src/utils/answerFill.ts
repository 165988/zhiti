import { reactive } from 'vue'
import {
  aiRoute,
  ensureQuestion,
  paperOf,
  questionIndexInPaper,
  removePendingAnswer,
  state,
  ui,
  updateQuestion,
  type PendingAnswer
} from '../store'
import { toast } from '../composables/toast'
import { recognizeAnswerLayout, recognizeQuestionLayout } from './layout'
import { buildLayoutImage, buildRegionsImage } from './layoutImage'
import { compressImage } from './image'
import { answerTag, questionTag } from './label'

/**
 * 「识别并填入」运行状态。
 * 放在模块级：任务本身不依赖题库组件，切到别的页面再回来时识别继续跑，进度与结果都还在。
 */
export const answerFill = reactive({
  busy: false,
  step: '',
  error: ''
})

export function resetAnswerFill(): void {
  answerFill.busy = false
  answerFill.step = ''
  answerFill.error = ''
}

/** 题目标签：学科 + 试卷内序号，与题库列表保持一致 */
function questionLabelOf(question: { id: number; paper_id: number | null }): string {
  return questionTag(paperOf(question)?.subject, questionIndexInPaper(question))
}

/** 把一个待处理答案框识别后写入目标题目；期间切换页面不会中断 */
export async function runAnswerFill(targetId: number, pending: PendingAnswer): Promise<void> {
  if (answerFill.busy) return
  const target = state.questions.find((item) => item.id === targetId)
  if (!target) {
    toast('题目已不存在，请刷新题库', 'warning')
    return
  }
  answerFill.busy = true
  answerFill.error = ''
  answerFill.step = '正在读取答案区域原图…'
  let step = '答案图读取'
  try {
    const rawImage = await buildRegionsImage(pending.paperId, pending.regions)
    if (!rawImage) throw new Error('无法读取答案区域原图，原试卷可能已被删除，请回到「题目切割」重新框选')
    const answerImage = await compressImage(rawImage).catch(() => rawImage)
    let question = await ensureQuestion(target.id)
    if (!question) throw new Error('题目已不存在，请刷新题库')
    const hadContent = question.has_content
    if (!hadContent) {
      step = '原图识别'
      answerFill.step = '步骤 1/2 · 正在识别原图生成题目文档…'
      const layoutImage = await buildLayoutImage(question)
      const route = aiRoute()
      if (!route) throw new Error('请先在「设置」里添加服务商并填写密钥')
      const layout = await recognizeQuestionLayout(route, layoutImage)
      await updateQuestion(question.id, { content: layout.content, text: layout.text })
      question = (await ensureQuestion(target.id)) ?? question
    }
    step = '答案识别'
    answerFill.step = hadContent ? '步骤 1/1 · 正在识别答案…' : '步骤 2/2 · 正在识别答案…'
    const route = aiRoute()
    if (!route) throw new Error('请先在「设置」里添加服务商并填写密钥')
    const recognized = await recognizeAnswerLayout(route, answerImage)
    step = '答案写入'
    answerFill.step = '正在写入参考答案…'
    await updateQuestion(question.id, { answer: recognized.text, answerBlocks: recognized.blocks, answerImage })
    const targetLabel = questionLabelOf(question)
    const pendingSubject = state.papers.find((p) => p.id === pending.paperId)?.subject
    const pendingNo =
      ui.pendingAnswers.filter((item) => item.paperId === pending.paperId).findIndex((item) => item.id === pending.id) +
      1
    const pendingLabel = answerTag(pendingSubject, pendingNo)
    removePendingAnswer(pending.id)
    const remains = ui.pendingAnswers.length
    const figures = recognized.figureCount ? `（含 ${recognized.figureCount} 张插图）` : ''
    toast(
      remains
        ? `已写入「${targetLabel}」的参考答案${figures}并移除「${pendingLabel}」，还有 ${remains} 个答案框待处理`
        : `已写入「${targetLabel}」的参考答案${figures}，请核对`,
      'success',
      4200
    )
  } catch (error) {
    answerFill.error = `${step}失败：${(error as Error).message || '未知错误'}`
    toast(answerFill.error, 'error', 5600)
  } finally {
    answerFill.busy = false
    answerFill.step = ''
  }
}
