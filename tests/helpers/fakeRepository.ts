import type { AppSettings, ContentDoc, KnowledgePoint, Paper, Question, QuestionSummary } from '../../src/types'
import type { Repository, SavedQuestionKeys } from '../../src/services/repository'

function summaryOf(question: Question): QuestionSummary {
  const {
    image: _image,
    analysis: _analysis,
    answerImage: _answerImage,
    answerBlocks: _answerBlocks,
    content: _content,
    ...summary
  } = question
  return summary
}

function hasContent(content: ContentDoc | undefined): boolean {
  return (content?.content ?? []).some((node) => {
    if (node.type === 'paragraph') {
      return (node.content ?? []).some(
        (child) => (child.type === 'text' && !!child.text?.trim()) || child.type === 'mathInline'
      )
    }
    if (node.type === 'mathBlock') return true
    if (node.type === 'figure') return !!node.attrs?.src
    return false
  })
}

export interface FakeRepository extends Repository {
  state: {
    papers: Paper[]
    questions: Map<number, Question>
    knowledge: KnowledgePoint[]
    settings?: AppSettings
    settingsMap: Map<string, unknown>
    sources: Map<number, ArrayBuffer>
    media: Map<string, string>
  }
}

/** 单元测试/组件测试用的内存仓库，行为与桌面实现保持同一套契约。 */
export function createFakeRepository(seed?: {
  papers?: Paper[]
  questions?: Question[]
  knowledge?: KnowledgePoint[]
  settings?: AppSettings
}): FakeRepository {
  const papers = seed?.papers ? [...seed.papers] : []
  const questions = new Map<number, Question>((seed?.questions ?? []).map((question) => [question.id, question]))
  const knowledge = seed?.knowledge ? [...seed.knowledge] : []
  const settingsMap = new Map<string, unknown>()
  const sources = new Map<number, ArrayBuffer>()
  const media = new Map<string, string>()
  let paperSeq = papers.reduce((max, paper) => Math.max(max, paper.id), 0)
  let questionSeq = [...questions.keys()].reduce((max, id) => Math.max(max, id), 0)
  let mediaSeq = 0

  const ensureMedia = (dataUrl: string | undefined): string | null => {
    if (!dataUrl || !dataUrl.startsWith('data:')) return null
    const key = `fake-${++mediaSeq}.jpg`
    media.set(key, dataUrl)
    return key
  }

  const repository: FakeRepository = {
    state: { papers, questions, knowledge, settings: seed?.settings, settingsMap, sources, media },

    async papers() {
      return [...papers]
    },

    async savePaper(paper) {
      if (!paper.id) {
        paperSeq += 1
        paper.id = paperSeq
        papers.push({ ...paper })
      } else {
        const index = papers.findIndex((item) => item.id === paper.id)
        if (index >= 0) papers[index] = { ...paper }
      }
      return paper.id
    },

    async removePaper(id) {
      const index = papers.findIndex((paper) => paper.id === id)
      if (index >= 0) papers.splice(index, 1)
      for (const question of [...questions.values()]) {
        if (question.paper_id === id) questions.delete(question.id)
      }
      sources.delete(id)
    },

    async questions() {
      return [...questions.values()].sort((a, b) => a.order - b.order).map(summaryOf)
    },

    async question(id) {
      const question = questions.get(id)
      return question ? structuredClone(question) : undefined
    },

    async saveQuestion(question) {
      const image_key = ensureMedia(question.image) ?? question.image_key
      const answer_image_key = ensureMedia(question.answerImage) ?? question.answer_image_key
      const next: Question = {
        ...structuredClone(question),
        image_key,
        answer_image_key,
        has_content: hasContent(question.content)
      }
      if (!next.id) {
        questionSeq += 1
        next.id = questionSeq
      }
      if (!next.order) next.order = questions.size + 1
      questions.set(next.id, next)
      const saved: SavedQuestionKeys = { id: next.id, image_key, answer_image_key }
      return saved
    },

    async removeQuestion(id) {
      questions.delete(id)
    },

    async clearQuestions() {
      questions.clear()
    },

    async knowledge() {
      return [...knowledge]
    },

    async saveKnowledge(point) {
      const existing = knowledge.find((item) => item.name === point.name && item.subject === point.subject)
      if (existing) return existing.id
      const next = { ...point, id: point.id || knowledge.length + 1 }
      knowledge.push(next)
      return next.id
    },

    async removeKnowledge(id) {
      const index = knowledge.findIndex((item) => item.id === id)
      if (index >= 0) knowledge.splice(index, 1)
    },

    async clearKnowledge() {
      knowledge.length = 0
    },

    async settings() {
      return repository.state.settings
    },

    async saveSettings(value) {
      repository.state.settings = value
    },

    async getSetting<T>(key: string) {
      return settingsMap.get(key) as T | undefined
    },

    async setSetting(key, value) {
      settingsMap.set(key, value)
    },

    async clearLibrary() {
      questions.clear()
      papers.length = 0
      knowledge.length = 0
      sources.clear()
    },

    async mediaGc() {
      return { removed: 0, bytes: 0 }
    },

    async saveSource(paperId, data) {
      sources.set(paperId, data)
    },

    async readSource(paperId) {
      return sources.get(paperId)
    },

    async removeSource(paperId) {
      sources.delete(paperId)
    },

    async mediaDataUrl(key) {
      const value = media.get(key)
      if (!value) throw new Error('图片不存在')
      return value
    }
  }

  return repository
}
