import { invoke, isTauri } from '@tauri-apps/api/core'
import type { AnswerBlock, AppSettings, ContentDoc, KnowledgePoint, Paper, Question, QuestionSummary } from '../types'
import { arrayBufferToBase64 } from '../utils/base64'
import {
  arrayBufferToDataUrl,
  getCachedMedia,
  getUploadedKey,
  loadMedia,
  mimeForKey,
  rememberMedia,
  rememberUpload,
  splitDataUrl,
  toArrayBuffer
} from './media'

type RawQuestion = Omit<Question, 'image' | 'answerImage' | 'answerBlocks' | 'content'> & {
  answer_blocks: AnswerBlock[] | null
  content: ContentDoc | null
}

export interface SavedQuestionKeys {
  id: number
  image_key: string | null
  answer_image_key: string | null
}

export interface Repository {
  papers(): Promise<Paper[]>
  savePaper(paper: Paper): Promise<number>
  removePaper(id: number): Promise<void>

  questions(): Promise<QuestionSummary[]>
  question(id: number): Promise<Question | undefined>
  saveQuestion(question: Question): Promise<SavedQuestionKeys>
  removeQuestion(id: number): Promise<void>
  clearQuestions(): Promise<void>

  knowledge(): Promise<KnowledgePoint[]>
  saveKnowledge(point: KnowledgePoint): Promise<number>
  removeKnowledge(id: number): Promise<void>
  clearKnowledge(): Promise<void>

  settings(): Promise<AppSettings | undefined>
  saveSettings(settings: AppSettings): Promise<void>
  getSetting<T>(key: string): Promise<T | undefined>
  setSetting(key: string, value: unknown): Promise<void>

  clearLibrary(): Promise<void>
  mediaGc(): Promise<{ removed: number; bytes: number }>

  saveSource(paperId: number, data: ArrayBuffer): Promise<void>
  readSource(paperId: number): Promise<ArrayBuffer | undefined>
  removeSource(paperId: number): Promise<void>

  mediaDataUrl(key: string): Promise<string>
}

function assertDesktop(): void {
  if (!isTauri()) {
    throw new Error('请从电脑上的知题桌面版启动')
  }
}

async function fetchMedia(key: string): Promise<string> {
  assertDesktop()
  const bytes = await invoke<ArrayBuffer | Uint8Array>('media_get', { key })
  return arrayBufferToDataUrl(toArrayBuffer(bytes), mimeForKey(key))
}

export async function mediaDataUrl(key: string): Promise<string> {
  return loadMedia(key, fetchMedia)
}

async function putMedia(dataUrl: string): Promise<string> {
  const uploaded = getUploadedKey(dataUrl)
  if (uploaded) return uploaded
  assertDesktop()
  const parts = splitDataUrl(dataUrl)
  if (!parts) throw new Error('不支持的图片数据格式')
  const key = await invoke<string>('media_put', { mime: parts.mime, dataBase64: parts.base64 })
  rememberUpload(dataUrl, key)
  rememberMedia(key, dataUrl)
  return key
}

async function resolveContent(content: ContentDoc): Promise<ContentDoc> {
  const doc = JSON.parse(JSON.stringify(content)) as ContentDoc
  // 各插图相互独立：并行加载，避免一题 N 张图产生 N 次串行 IPC 往返
  const figures = (doc.content ?? []).filter((node) => {
    if (node.type !== 'figure') return false
    const src = typeof node.attrs?.src === 'string' ? node.attrs.src : ''
    return src.startsWith('media:')
  })
  await Promise.all(
    figures.map(async (node) => {
      const attrs = node.attrs ?? {}
      const src = typeof attrs.src === 'string' ? attrs.src : ''
      try {
        node.attrs = { ...attrs, src: await mediaDataUrl(src.slice('media:'.length)), unresolved: false }
      } catch {
        node.attrs = { ...attrs, src: '', unresolved: true }
      }
    })
  )
  return doc
}

async function persistFigureSrc(src: string): Promise<string> {
  if (!src) return ''
  if (src.startsWith('media:')) return src
  if (!src.startsWith('data:')) return ''
  return `media:${await putMedia(src)}`
}

async function persistContent(content: ContentDoc): Promise<ContentDoc> {
  const doc = JSON.parse(JSON.stringify(content)) as ContentDoc
  for (const node of doc.content ?? []) {
    if (node.type !== 'figure') continue
    const src = typeof node.attrs?.src === 'string' ? node.attrs.src : ''
    const persisted = await persistFigureSrc(src)
    node.attrs = { ...(node.attrs ?? {}), src: persisted }
  }
  return doc
}

async function persistImage(dataUrl: string | undefined, existingKey: string | null): Promise<string | null> {
  if (!dataUrl) return null
  if (existingKey && getCachedMedia(existingKey) === dataUrl) return existingKey
  if (!dataUrl.startsWith('data:')) return existingKey
  return await putMedia(dataUrl)
}

function toSummary(question: Question): QuestionSummary {
  const {
    image,
    analysis: _analysis,
    answerImage: _answerImage,
    answerBlocks: _answerBlocks,
    content: _content,
    ...summary
  } = question
  void image
  return summary
}

export function summaryOf(question: Question): QuestionSummary {
  return toSummary(question)
}

class DesktopRepository implements Repository {
  async papers(): Promise<Paper[]> {
    assertDesktop()
    return await invoke<Paper[]>('papers_list')
  }

  async savePaper(paper: Paper): Promise<number> {
    assertDesktop()
    return await invoke<number>('paper_save', { value: paper })
  }

  async removePaper(id: number): Promise<void> {
    assertDesktop()
    await invoke<void>('paper_remove', { id })
  }

  async questions(): Promise<QuestionSummary[]> {
    assertDesktop()
    return await invoke<QuestionSummary[]>('questions_list')
  }

  async question(id: number): Promise<Question | undefined> {
    assertDesktop()
    const raw = await invoke<RawQuestion | null>('question_get', { id })
    if (!raw) return undefined
    const [image, answerImage, content] = await Promise.all([
      raw.image_key ? mediaDataUrl(raw.image_key).catch(() => '') : Promise.resolve(''),
      raw.answer_image_key ? mediaDataUrl(raw.answer_image_key).catch(() => undefined) : Promise.resolve(undefined),
      raw.content ? resolveContent(raw.content) : Promise.resolve(undefined)
    ])
    return {
      ...raw,
      image,
      answerImage: answerImage || undefined,
      answerBlocks: raw.answer_blocks ?? undefined,
      content
    }
  }

  async saveQuestion(question: Question): Promise<SavedQuestionKeys> {
    assertDesktop()
    const image_key = await persistImage(question.image, question.image_key)
    const answer_image_key = await persistImage(question.answerImage, question.answer_image_key)
    const content = question.content ? await persistContent(question.content) : null
    const payload = {
      id: question.id,
      paper_id: question.paper_id,
      regions: question.regions,
      text: question.text,
      answer: question.answer,
      answer_blocks: question.answerBlocks ?? null,
      difficulty: question.difficulty,
      question_type: question.question_type,
      created_at: question.created_at,
      order: question.order,
      knowledge: question.knowledge,
      analysis: question.analysis,
      content,
      image_key,
      answer_image_key
    }
    const id = await invoke<number>('question_save', { value: payload })
    if (image_key && question.image) rememberMedia(image_key, question.image)
    if (answer_image_key && question.answerImage) rememberMedia(answer_image_key, question.answerImage)
    return { id, image_key, answer_image_key }
  }

  async removeQuestion(id: number): Promise<void> {
    assertDesktop()
    await invoke<void>('question_remove', { id })
  }

  async clearQuestions(): Promise<void> {
    assertDesktop()
    await invoke<void>('questions_clear')
  }

  async knowledge(): Promise<KnowledgePoint[]> {
    assertDesktop()
    return await invoke<KnowledgePoint[]>('knowledge_list')
  }

  async saveKnowledge(point: KnowledgePoint): Promise<number> {
    assertDesktop()
    return await invoke<number>('knowledge_save', { value: point })
  }

  async removeKnowledge(id: number): Promise<void> {
    assertDesktop()
    await invoke<void>('knowledge_remove', { id })
  }

  async clearKnowledge(): Promise<void> {
    assertDesktop()
    await invoke<void>('knowledge_clear')
  }

  async settings(): Promise<AppSettings | undefined> {
    assertDesktop()
    const value = await invoke<AppSettings | null>('settings_get', { key: 'app' })
    return value ?? undefined
  }

  async saveSettings(settings: AppSettings): Promise<void> {
    assertDesktop()
    await invoke<void>('settings_set', { key: 'app', value: settings })
  }

  async getSetting<T>(key: string): Promise<T | undefined> {
    assertDesktop()
    const value = await invoke<T | null>('settings_get', { key })
    return value ?? undefined
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    assertDesktop()
    await invoke<void>('settings_set', { key, value })
  }

  async clearLibrary(): Promise<void> {
    assertDesktop()
    await invoke<void>('library_clear')
  }

  async mediaGc(): Promise<{ removed: number; bytes: number }> {
    assertDesktop()
    return await invoke<{ removed: number; bytes: number }>('media_gc')
  }

  async saveSource(paperId: number, data: ArrayBuffer): Promise<void> {
    assertDesktop()
    await invoke<void>('source_save', { paperId, dataBase64: arrayBufferToBase64(data) })
  }

  async readSource(paperId: number): Promise<ArrayBuffer | undefined> {
    assertDesktop()
    try {
      const bytes = await invoke<ArrayBuffer | Uint8Array>('source_read', { paperId })
      return toArrayBuffer(bytes)
    } catch {
      return undefined
    }
  }

  async removeSource(paperId: number): Promise<void> {
    assertDesktop()
    await invoke<void>('source_remove', { paperId })
  }

  async mediaDataUrl(key: string): Promise<string> {
    return await mediaDataUrl(key)
  }
}

const current: Repository = new DesktopRepository()

/** 统一入口：组件与 store 只依赖这个对象 */
export const repository: Repository = {
  papers: () => current.papers(),
  savePaper: (paper) => current.savePaper(paper),
  removePaper: (id) => current.removePaper(id),
  questions: () => current.questions(),
  question: (id) => current.question(id),
  saveQuestion: (question) => current.saveQuestion(question),
  removeQuestion: (id) => current.removeQuestion(id),
  clearQuestions: () => current.clearQuestions(),
  knowledge: () => current.knowledge(),
  saveKnowledge: (point) => current.saveKnowledge(point),
  removeKnowledge: (id) => current.removeKnowledge(id),
  clearKnowledge: () => current.clearKnowledge(),
  settings: () => current.settings(),
  saveSettings: (settings) => current.saveSettings(settings),
  getSetting: <T>(key: string) => current.getSetting<T>(key),
  setSetting: (key, value) => current.setSetting(key, value),
  clearLibrary: () => current.clearLibrary(),
  mediaGc: () => current.mediaGc(),
  saveSource: (paperId, data) => current.saveSource(paperId, data),
  readSource: (paperId) => current.readSource(paperId),
  removeSource: (paperId) => current.removeSource(paperId),
  mediaDataUrl: (key) => current.mediaDataUrl(key)
}
