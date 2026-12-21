import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import type { ComposePaper, QuestionSummary } from '../types'
import { repository } from '../services/repository'
import { paperOf, state } from '../store'
import {
  COMPOSE_STATE_VERSION,
  COMPOSE_STORAGE_KEY,
  addQuestionsToCompose,
  composeFromQuestions,
  createComposePaper,
  duplicateComposePaper,
  normalizeComposeState
} from '../utils/compose'

const SAVE_DELAY = 500

/**
 * 组卷草稿：多份草稿的增删改与自动保存。
 * 持久化复用现有 settings 表（key = compose.papers），不影响 Rust 端 schema。
 */
export const useComposeStore = defineStore('compose', () => {
  const papers = ref<ComposePaper[]>([])
  const activeId = ref('')
  const loaded = ref(false)
  const saving = ref(false)
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  const activePaper = computed<ComposePaper | undefined>(
    () => papers.value.find((paper) => paper.id === activeId.value) ?? papers.value[0]
  )

  const questionMap = computed(() => {
    const map = new Map<number, QuestionSummary>()
    for (const question of state.questions) map.set(question.id, question)
    return map
  })

  async function writeNow(): Promise<void> {
    if (!loaded.value) return
    saving.value = true
    try {
      await repository.setSetting(COMPOSE_STORAGE_KEY, {
        version: COMPOSE_STATE_VERSION,
        activeId: activeId.value,
        papers: papers.value
      })
    } catch {
      /* 写入失败不打断编辑；下次改动会再次尝试 */
    } finally {
      saving.value = false
    }
  }

  function scheduleSave(): void {
    if (!loaded.value) return
    saving.value = true
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      void writeNow()
    }, SAVE_DELAY)
  }

  /** 立即落盘未保存改动（离开组卷页时调用） */
  function flush(): void {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (loaded.value) void writeNow()
  }

  watch([papers, activeId], scheduleSave, { deep: true })

  async function load(): Promise<void> {
    if (loaded.value) return
    try {
      const raw = await repository.getSetting<unknown>(COMPOSE_STORAGE_KEY)
      const restored = normalizeComposeState(raw)
      if (restored) {
        papers.value = restored.papers
        activeId.value = restored.activeId
      }
    } catch {
      /* 读取失败时从空草稿开始 */
    } finally {
      loaded.value = true
    }
  }

  function touch(paper: ComposePaper): void {
    paper.updatedAt = new Date().toISOString()
  }

  function selectPaper(id: string): void {
    if (papers.value.some((paper) => paper.id === id)) activeId.value = id
  }

  function newPaper(title = '未命名组卷'): ComposePaper {
    const paper = createComposePaper({ title })
    papers.value.push(paper)
    activeId.value = paper.id
    return paper
  }

  function duplicatePaper(id: string): ComposePaper | null {
    const source = papers.value.find((paper) => paper.id === id)
    if (!source) return null
    const copy = duplicateComposePaper(source)
    const index = papers.value.findIndex((paper) => paper.id === id)
    papers.value.splice(index + 1, 0, copy)
    activeId.value = copy.id
    return copy
  }

  function removePaper(id: string): void {
    const index = papers.value.findIndex((paper) => paper.id === id)
    if (index < 0) return
    papers.value.splice(index, 1)
    if (activeId.value === id) {
      activeId.value = papers.value[Math.min(index, papers.value.length - 1)]?.id ?? ''
    }
  }

  function ensureDraft(): ComposePaper {
    return activePaper.value ?? newPaper()
  }

  function renamePaper(id: string, title: string): void {
    const paper = papers.value.find((entry) => entry.id === id)
    if (!paper) return
    paper.title = title
    touch(paper)
  }

  /** 由题库勾选的题目创建新组卷并切过去；没有有效题目时返回 null */
  async function createFromQuestions(questionIds: number[]): Promise<ComposePaper | null> {
    await load()
    const ids = new Set(questionIds)
    const selected = state.questions.filter((question) => ids.has(question.id))
    if (!selected.length) return null
    const base = selected[0]
    const sourcePaper = paperOf(base)
    const hint = [sourcePaper?.grade, sourcePaper?.subject].filter(Boolean).join('')
    // 优先沿用来源试卷标题（可能已在整卷里改过大标题），让组卷卷头主标题与之一致
    const sourceTitle = sourcePaper?.title.trim()
    const paper = composeFromQuestions(selected, sourceTitle || (hint ? `${hint}组卷` : '未命名组卷'))
    papers.value.push(paper)
    activeId.value = paper.id
    return paper
  }

  /** 把题库题目加入当前草稿；target 为 'auto' 时按题型归入大题 */
  function addQuestions(questionIds: number[], target: 'auto' | string = 'auto'): number[] {
    const paper = ensureDraft()
    const ids = new Set(questionIds)
    const questions = state.questions.filter((question) => ids.has(question.id))
    const added = addQuestionsToCompose(paper, questions, target)
    if (added.length) touch(paper)
    return added
  }

  return {
    papers,
    activeId,
    loaded,
    saving,
    activePaper,
    questionMap,
    load,
    flush,
    selectPaper,
    newPaper,
    duplicatePaper,
    removePaper,
    ensureDraft,
    renamePaper,
    createFromQuestions,
    addQuestions,
    touch
  }
})
