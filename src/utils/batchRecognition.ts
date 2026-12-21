import type { Question, QuestionSummary } from '../types'
import {
  addKnowledgePoint,
  aiRoute,
  batchLayout,
  beginBatchLayout,
  paperOf,
  questionIndexInPaper,
  recognizingIds,
  resetBatchLayout,
  state,
  updateQuestion
} from '../store'
import { analyzeQuestion, recommendKnowledge } from '../ai/tasks'
import { questionTag } from './label'
import { toast } from '../composables/toast'

export interface BatchRecognitionOptions {
  withKnowledge: boolean
  withAnalysis: boolean
}

function isActive(runId: number): boolean {
  return batchLayout.running && batchLayout.runId === runId
}

function labelOf(question: QuestionSummary): string {
  return questionTag(paperOf(question)?.subject, questionIndexInPaper(question))
}

/** 任务运行期间新增的题目：接在当前任务队尾，避免与正在跑的批量任务抢模型 */
let pendingIds: number[] = []

/** 启动批量识别；已有任务在跑时返回 false，避免重复启动 */
export function startBatchRecognition(ids: number[], options: BatchRecognitionOptions): boolean {
  if (batchLayout.running) return false
  const targets = ids.filter((id) => state.questions.some((q) => q.id === id))
  if (!targets.length) return false
  const runId = beginBatchLayout(targets.length)
  void runBatch(targets, options, runId)
  return true
}

/** 单题后台识别（切题页创建题目后调用）：有任务在跑时排队，题库卡片显示「识别中」 */
export function enqueueQuestionRecognition(id: number): boolean {
  if (!state.questions.some((q) => q.id === id)) return false
  if (batchLayout.running) {
    if (batchLayout.stopping) return false
    pendingIds.push(id)
    batchLayout.total += 1
    return true
  }
  return startBatchRecognition([id], { withKnowledge: false, withAnalysis: false })
}

/** 请求停止：当前题目完成后退出循环 */
export function requestStopBatchRecognition(): void {
  if (batchLayout.running) batchLayout.stopping = true
}

async function runBatch(ids: number[], options: BatchRecognitionOptions, runId: number): Promise<void> {
  let processed = 0
  const queue = [...ids]
  const allIds = [...ids]
  try {
    // 排版识别依赖 KaTeX 等重库：任务真正启动时才加载，避免进入启动主包
    const [{ recognizeQuestionLayout }, { buildLayoutImage }] = await Promise.all([
      import('./layout'),
      import('./layoutImage')
    ])
    // 任务开始时快照模型路由：中途改设置不影响本次批量（与 DSH 会话固定模型的语义一致）
    const route = aiRoute()
    if (!route) {
      toast('请先在「设置」里添加服务商并填写密钥', 'warning', 5200)
      return
    }
    while (queue.length) {
      if (!isActive(runId)) return
      if (batchLayout.stopping) break

      const id = queue.shift() as number
      const question = state.questions.find((q) => q.id === id)
      if (!question) {
        // 任务开始后被删除的题目直接跳过
        batchLayout.failed.push(`题目 #${id}（已删除）`)
        processed += 1
        batchLayout.done = processed
        continue
      }

      const label = labelOf(question)
      batchLayout.current = label
      recognizingIds.add(question.id)
      try {
        const image = await buildLayoutImage(question)
        const result = await recognizeQuestionLayout(route, image)
        if (!isActive(runId)) return
        if (!state.questions.some((q) => q.id === question.id)) {
          batchLayout.failed.push(`${label}（已删除）`)
          processed += 1
          batchLayout.done = processed
          continue
        }

        const patch: Partial<Question> = { content: result.content, text: result.text }
        const paper = paperOf(question)
        const subject = paper?.subject ?? ''
        const grade = paper?.grade ?? ''
        let knowledgeNames: string[] | null = null

        if (options.withKnowledge) {
          batchLayout.current = `${label} · 生成知识点`
          try {
            const names = await recommendKnowledge(
              route,
              { text: result.text, subject, grade },
              state.knowledge.map((k) => k.name)
            )
            if (!isActive(runId)) return
            if (state.questions.some((q) => q.id === question.id)) {
              for (const name of names) await addKnowledgePoint(name, subject)
              knowledgeNames = names
            }
          } catch {
            /* 知识点生成失败不影响题目文档结果 */
          }
        }

        if (options.withAnalysis) {
          batchLayout.current = `${label} · 生成题目理解`
          try {
            patch.analysis = await analyzeQuestion(route, {
              text: result.text,
              subject,
              grade,
              answer: question.answer
            })
            if (!isActive(runId)) return
          } catch {
            /* 题目理解生成失败不影响题目文档结果 */
          }
        }

        // 写回前基于最新数据合并知识点，避免覆盖识别期间用户手动保存的编辑
        if (knowledgeNames) {
          const latest = state.questions.find((q) => q.id === question.id)
          if (latest) patch.knowledge = Array.from(new Set([...latest.knowledge, ...knowledgeNames]))
        }
        await updateQuestion(question.id, patch)
      } catch {
        batchLayout.failed.push(label)
      } finally {
        recognizingIds.delete(question.id)
      }
      processed += 1
      batchLayout.done = processed
      // 任务运行期间新增的题目接在队尾
      if (pendingIds.length) {
        queue.push(...pendingIds)
        allIds.push(...pendingIds)
        pendingIds = []
      }
    }

    if (!isActive(runId)) return
    const stopped = batchLayout.stopping
    const failed = batchLayout.failed.length
    const ok = processed - failed
    const remain = allIds.filter((id) => {
      const question = state.questions.find((item) => item.id === id)
      return !!question && !question.has_content
    }).length
    const head = stopped ? `已停止一键识别：成功 ${ok} 道` : `一键识别完成：成功 ${ok} 道`
    const tail = failed
      ? `，失败 ${failed} 道（${batchLayout.failed.slice(0, 3).join('、')}${failed > 3 ? ' 等' : ''}）`
      : ''
    const rest = stopped && remain ? `，还有 ${remain} 道未识别` : ''
    toast(`${head}${tail}${rest}`, failed ? 'warning' : 'success', 6200)
  } finally {
    if (batchLayout.runId === runId) resetBatchLayout()
    // 停止或提前退出时残留的排队题目：续跑一次，避免丢失
    if (pendingIds.length) {
      const rest = pendingIds
      pendingIds = []
      if (!startBatchRecognition(rest, { withKnowledge: false, withAnalysis: false })) pendingIds = rest
    }
  }
}
