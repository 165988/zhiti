<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  Layers,
  Filter,
  Loader2,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Tag,
  Trash2,
  X
} from 'lucide-vue-next'
import AppModal from '../components/AppModal.vue'
import ExportDialog from '../components/ExportDialog.vue'
import QuestionPaperView from '../components/QuestionPaperView.vue'
import {
  addKnowledgePoint,
  aiRoute,
  batchLayout,
  deleteQuestion,
  ensureQuestion,
  paperOf,
  questionById,
  questionIndexInPaper,
  recognizingIds,
  removePendingAnswer,
  state,
  ui,
  updateQuestion
} from '../store'
import { toast } from '../composables/toast'
import { useComposeStore } from '../stores/compose'
import { analyzeQuestion, generateAnswer, recommendKnowledge } from '../ai'
import { docToPlainText, hasContentDoc, recognizeAnswerLayout, recognizeQuestionLayout } from '../utils/layout'
import { buildLayoutImage } from '../utils/layoutImage'
import { answerFill, resetAnswerFill, runAnswerFill } from '../utils/answerFill'
import { requestStopBatchRecognition, startBatchRecognition } from '../utils/batchRecognition'
import { mergeContinuationLines } from '../utils/reflow'
import { isTypingTarget } from '../utils/dom'
import { renderMathText } from '../utils/mathText'
import { questionTag, subjectName } from '../utils/label'
import {
  DIFFICULTY_LABELS,
  QUESTION_TYPES,
  TYPE_BADGE_CLASS,
  GRADES,
  difficultyLabel,
  type AnswerBlock,
  type ContentDoc,
  type Question,
  type QuestionSummary
} from '../types'

const router = useRouter()
const composeStore = useComposeStore()
const vueRoute = useRoute()

/** 筛选/排序/分页：初始化自 ui.bankView，离开题库页再回来时原样恢复 */
const keyword = ref(ui.bankView.keyword)
const filterSubject = ref(ui.bankView.subject)
const filterGrade = ref(ui.bankView.grade)
const filterYear = ref(ui.bankView.year)
const filterType = ref(ui.bankView.type)
const filterDifficulty = ref(ui.bankView.difficulty)
const filterKnowledge = ref(ui.bankView.knowledge)
const filterPaper = ref(ui.bankView.paper)
const sortBy = ref<'order' | 'new' | 'difficulty'>(ui.bankView.sortBy)

const pageIndex = ref(ui.bankView.pageIndex)
const pageSize = 24
const draft = ref<Question | null>(null)
const dirty = ref(false)
const saving = ref(false)
const aiBusy = ref<'' | 'knowledge' | 'analysis'>('')
const answerRecognizing = ref(false)
const answerGenerating = ref(false)
const answerPickTargetId = ref<number | null>(null)
const answerOverwriteTarget = ref<QuestionSummary | null>(null)
const pendingDelete = ref<QuestionSummary | null>(null)
const imagePreview = ref('')
const layoutBusy = ref(false)
const layoutStatus = ref('')
const pendingLayout = ref(false)
const pendingBatch = ref(false)
const batchKnowledge = ref(false)
const batchAnalysis = ref(false)
const paperOpen = ref(false)
let suppressDirty = false

const activePaper = computed(() => (draft.value ? paperOf(draft.value) : undefined))
const hasDraftContent = computed(() => hasContentDoc(draft.value?.content))
const editorContent = computed<ContentDoc>(() => draft.value?.content ?? { type: 'doc', content: [] })
const paperImage = computed(() => draft.value?.image ?? '')
const paperTitle = computed(() => {
  if (!draft.value) return '题目文档'
  return `${questionLabelOf(draft.value)} · 题目文档`
})
/** 后台识别/答案填入更新题目后，同步当前打开的文档；有未保存编辑时以用户内容为准 */
watch(
  () => state.detailVersion,
  () => {
    if (!draft.value || dirty.value) return
    const latest = state.details.get(draft.value.id)
    if (!latest) return
    const sameContent = !!latest.content && JSON.stringify(latest.content) === JSON.stringify(draft.value.content)
    const sameAnswer =
      latest.answer === draft.value.answer &&
      (latest.answerImage ?? '') === (draft.value.answerImage ?? '') &&
      JSON.stringify(latest.answerBlocks ?? []) === JSON.stringify(draft.value.answerBlocks ?? [])
    if (sameContent && sameAnswer) return
    suppressDirty = true
    if (!sameContent) {
      draft.value.content = latest.content ? (JSON.parse(JSON.stringify(latest.content)) as ContentDoc) : undefined
      draft.value.text = latest.text
      draft.value.knowledge = [...latest.knowledge]
      draft.value.analysis = latest.analysis
    }
    if (!sameAnswer) {
      draft.value.answer = latest.answer
      draft.value.answerImage = latest.answerImage
      draft.value.answerBlocks = latest.answerBlocks
        ? (JSON.parse(JSON.stringify(latest.answerBlocks)) as AnswerBlock[])
        : undefined
    }
    void nextTick(() => {
      suppressDirty = false
    })
  }
)
const activePending = computed(() => ui.pendingAnswers.find((item) => item.id === ui.activePendingAnswerId) ?? null)
const answerPickPaper = computed(() => {
  const pending = activePending.value
  return pending ? (state.papers.find((p) => p.id === pending.paperId) ?? null) : null
})
/** 答案框称呼：只带学科，不带序号 */
const activePendingLabel = computed(() => `${subjectName(answerPickPaper.value?.subject)}答案`)
const answerPickTarget = computed(() =>
  answerPickTargetId.value == null ? null : (questionById.value.get(answerPickTargetId.value) ?? null)
)
const answerPickSummary = computed(() => {
  const question = answerPickTarget.value
  if (!question) return ''
  const line =
    (question.text || '')
      .split('\n')
      .map((item) => item.trim())
      .find(Boolean) || '（无题干文字）'
  return `${questionLabelOf(question)} · ${paperOf(question)?.title || '未关联试卷'} · ${line}`
})
const answerOverwriteLabel = computed(() =>
  answerOverwriteTarget.value ? questionLabelOf(answerOverwriteTarget.value) : ''
)

/** 草稿每次真实变更自增，用于保存完成后判断「保存期间是否又有新编辑」 */
let draftRevision = 0
watch(
  draft,
  () => {
    if (!suppressDirty) {
      dirty.value = true
      draftRevision += 1
    }
  },
  { deep: true }
)

watch(keyword, (value) => {
  ui.bankKeyword = value
  pageIndex.value = 1
})

/** 任何筛选/排序/翻页变化都写回会话状态，离开本视图再回来时原样恢复 */
watch(
  [
    keyword,
    filterSubject,
    filterGrade,
    filterYear,
    filterType,
    filterDifficulty,
    filterKnowledge,
    filterPaper,
    sortBy,
    pageIndex
  ],
  () => {
    ui.bankView.keyword = keyword.value
    ui.bankView.subject = filterSubject.value
    ui.bankView.grade = filterGrade.value
    ui.bankView.year = filterYear.value
    ui.bankView.type = filterType.value
    ui.bankView.difficulty = filterDifficulty.value
    ui.bankView.knowledge = filterKnowledge.value
    ui.bankView.paper = filterPaper.value
    ui.bankView.sortBy = sortBy.value
    ui.bankView.pageIndex = pageIndex.value
  }
)

watch(
  () => [ui.pendingAnswers.length, ui.activePendingAnswerId] as const,
  () => {
    answerPickTargetId.value = null
    validatePendingAnswer()
  }
)

const years = computed(() => Array.from(new Set(state.papers.map((p) => p.year))).sort((a, b) => b - a))
const subjectOptions = computed(() =>
  Array.from(new Set(state.papers.map((p) => p.subject.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, 'zh-CN')
  )
)
const gradeOptions = computed(() => {
  const rank = (grade: string) => {
    const index = GRADES.indexOf(grade)
    return index === -1 ? GRADES.length : index
  }
  return Array.from(new Set(state.papers.map((p) => p.grade.trim()).filter(Boolean))).sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b, 'zh-CN')
  )
})
const knowledgeOptions = computed(() =>
  Array.from(new Set(state.questions.flatMap((q) => q.knowledge))).sort((a, b) => a.localeCompare(b, 'zh-CN'))
)

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  const list = state.questions.filter((q) => {
    const paper = paperOf(q)
    if (filterSubject.value && (paper?.subject ?? '').trim() !== filterSubject.value) return false
    if (filterGrade.value && (paper?.grade ?? '').trim() !== filterGrade.value) return false
    if (filterYear.value && String(paper?.year) !== filterYear.value) return false
    if (filterPaper.value && String(q.paper_id) !== filterPaper.value) return false
    if (filterType.value && q.question_type !== filterType.value) return false
    if (filterDifficulty.value && String(q.difficulty) !== filterDifficulty.value) return false
    if (filterKnowledge.value && !q.knowledge.includes(filterKnowledge.value)) return false
    if (kw) {
      const haystack = [
        q.text,
        q.answer,
        q.question_type,
        q.knowledge.join(' '),
        paper?.title ?? '',
        paper?.subject ?? ''
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(kw)) return false
    }
    return true
  })
  if (sortBy.value === 'new') return [...list].sort((a, b) => b.created_at.localeCompare(a.created_at))
  if (sortBy.value === 'difficulty') return [...list].sort((a, b) => b.difficulty - a.difficulty || a.order - b.order)
  return [...list].sort((a, b) => a.order - b.order)
})

const totalPages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const paged = computed(() => filtered.value.slice((pageIndex.value - 1) * pageSize, pageIndex.value * pageSize))
const hasFilters = computed(
  () =>
    !!(
      keyword.value ||
      filterSubject.value ||
      filterGrade.value ||
      filterYear.value ||
      filterType.value ||
      filterDifficulty.value ||
      filterKnowledge.value ||
      filterPaper.value
    )
)
const filterOpen = ref(false)
/** 面板内当前展开的下拉；用于「点空白只收起、不误开新下拉」的判定 */
let openedFilterSelect: HTMLSelectElement | null = null

function onFilterPopoverDown(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (!target) return
  // 底部操作按钮（重置全部 / 完成）照常响应
  if (target.closest('.filter-actions')) return

  const select = target instanceof HTMLSelectElement ? target : null
  if (!select) {
    // 面板内空白处/字段文字：有已展开的下拉就收起，没有则无反应
    event.preventDefault()
    openedFilterSelect = null
    return
  }
  if (openedFilterSelect && openedFilterSelect !== select) {
    // 已有别的下拉展开：本次点击只收起旧的，不展开新的
    event.preventDefault()
    openedFilterSelect = null
    return
  }
  if (openedFilterSelect === select) {
    // 点回同一个框：交给浏览器收起
    openedFilterSelect = null
    return
  }
  // 只有点在框内才会走到这里：展开并记录
  openedFilterSelect = select
}

function closeFilterSelect() {
  openedFilterSelect = null
}

watch(filterOpen, (open) => {
  if (!open) openedFilterSelect = null
})
const activeFilters = computed<{ label: string; clear: () => void }[]>(() => {
  const chips: { label: string; clear: () => void }[] = []
  if (keyword.value.trim()) chips.push({ label: `关键词：${keyword.value.trim()}`, clear: () => (keyword.value = '') })
  if (filterSubject.value)
    chips.push({ label: `学科：${filterSubject.value}`, clear: () => (filterSubject.value = '') })
  if (filterGrade.value) chips.push({ label: `年级：${filterGrade.value}`, clear: () => (filterGrade.value = '') })
  if (filterYear.value) chips.push({ label: `${filterYear.value} 年`, clear: () => (filterYear.value = '') })
  if (filterType.value) chips.push({ label: `题型：${filterType.value}`, clear: () => (filterType.value = '') })
  if (filterDifficulty.value) {
    const level = Number(filterDifficulty.value)
    chips.push({
      label: `难度：${difficultyLabel(level)}`,
      clear: () => (filterDifficulty.value = '')
    })
  }
  if (filterKnowledge.value) {
    chips.push({ label: `知识点：${filterKnowledge.value}`, clear: () => (filterKnowledge.value = '') })
  }
  if (filterPaper.value) {
    const paper = state.papers.find((item) => String(item.id) === filterPaper.value)
    chips.push({ label: `出处：${paper?.title ?? filterPaper.value}`, clear: () => (filterPaper.value = '') })
  }
  return chips
})
const unrecognizedQuestions = computed(() => filtered.value.filter((q) => !q.has_content))

watch(filtered, () => {
  pageIndex.value = Math.min(pageIndex.value, totalPages.value)
})

watch(subjectOptions, (options) => {
  if (filterSubject.value && !options.includes(filterSubject.value)) filterSubject.value = ''
})

watch(gradeOptions, (options) => {
  if (filterGrade.value && !options.includes(filterGrade.value)) filterGrade.value = ''
})

watch(
  () => state.papers.map((p) => p.id),
  (ids) => {
    if (filterPaper.value && !ids.includes(Number(filterPaper.value))) filterPaper.value = ''
  }
)

function snippet(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > 110 ? `${clean.slice(0, 110)}…` : clean
}

/** 题目编号：学科 + 该试卷内序号，如「物理3」 */
function questionLabelOf(question: QuestionSummary): string {
  return questionTag(paperOf(question)?.subject, questionIndexInPaper(question))
}

function resetFilters() {
  keyword.value = ''
  filterSubject.value = ''
  filterGrade.value = ''
  filterYear.value = ''
  filterType.value = ''
  filterDifficulty.value = ''
  filterKnowledge.value = ''
  filterPaper.value = ''
  sortBy.value = 'order'
  pageIndex.value = 1
  filterOpen.value = false
}

function toggleSelect(id: number) {
  ui.exportIds = ui.exportIds.includes(id) ? ui.exportIds.filter((x) => x !== id) : [...ui.exportIds, id]
}

function selectAllVisible() {
  const ids = new Set(ui.exportIds)
  filtered.value.forEach((q) => ids.add(q.id))
  ui.exportIds = Array.from(ids)
  toast(`已选中 ${ui.exportIds.length} 道题`, 'success', 1800)
}

function goExport() {
  if (!ui.exportIds.length) {
    toast('请先选择需要导出的题目', 'warning')
    return
  }
  ui.exportOpen = true
}

/** 把已选题目按题型分组创建一份新的组卷草稿，并跳到组卷工作台 */
async function goCompose() {
  if (!ui.exportIds.length) {
    toast('请先选择需要组卷的题目', 'warning')
    return
  }
  const paper = await composeStore.createFromQuestions([...ui.exportIds])
  if (!paper) {
    toast('所选题目已不在题库', 'warning')
    return
  }
  toast(`已创建组卷「${paper.title}」并带入 ${paper.items.length} 道题`, 'success', 2400)
  ui.selectMode = false
  ui.exportIds = []
  void router.push('/compose')
}

function formatDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 小眼睛：按需加载完整题目后预览原图 */
async function previewImage(summary: QuestionSummary) {
  const question = await ensureQuestion(summary.id)
  if (!question?.image) {
    toast('这道题没有可查看的原图', 'warning')
    return
  }
  imagePreview.value = question.image
}

async function flushDraft(silent = true): Promise<void> {
  if (!draft.value || !dirty.value) return
  await saveDraft(silent)
}

/** 快速连点卡片时，丢弃过期的打开请求，避免慢者后返回覆盖新草稿 */
let openToken = 0
async function openQuestion(summary: QuestionSummary) {
  const token = ++openToken
  if (draft.value && dirty.value) await flushDraft(true)
  const question = await ensureQuestion(summary.id)
  if (token !== openToken) return
  if (!question) {
    toast('题目已不存在，请刷新题库', 'warning')
    return
  }
  ui.activeQuestionId = question.id
  suppressDirty = true
  draft.value = {
    ...question,
    knowledge: [...question.knowledge],
    regions: [...question.regions],
    content: question.content ? (JSON.parse(JSON.stringify(question.content)) as ContentDoc) : undefined,
    answerBlocks: question.answerBlocks
      ? (JSON.parse(JSON.stringify(question.answerBlocks)) as AnswerBlock[])
      : undefined
  }
  paperOpen.value = false
  await nextTick()
  suppressDirty = false
  dirty.value = false
}

/** 保存串行化：Ctrl+S、切题 flush、卸载 flush 并发触发时排队执行，避免读-改-写互相覆盖 */
let saveChain: Promise<void> = Promise.resolve()
function saveDraft(silent = false): Promise<void> {
  const task = saveChain.then(() => performSave(silent))
  saveChain = task.then(
    () => undefined,
    () => undefined
  )
  return task
}

async function performSave(silent: boolean) {
  if (!draft.value) return
  saving.value = true
  const revision = draftRevision
  try {
    const current = draft.value
    await updateQuestion(current.id, {
      text: current.content ? docToPlainText(current.content) : current.text,
      content: current.content,
      answer: current.answer,
      answerImage: current.answerImage,
      answerBlocks: current.answerBlocks,
      difficulty: current.difficulty,
      question_type: current.question_type,
      knowledge: [...current.knowledge],
      analysis: current.analysis
    })
    for (const name of current.knowledge) {
      await addKnowledgePoint(name, paperOf(current)?.subject ?? '')
    }
    // 保存期间用户继续编辑时保留 dirty 标记，交给下一次保存
    if (draftRevision === revision) dirty.value = false
    if (!silent) toast('已保存题目修改', 'success')
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    saving.value = false
  }
}

async function runAi(kind: 'knowledge' | 'analysis') {
  if (!draft.value) return
  // AI 调用最长 90s：快照题目身份，写回前校验，避免结果污染切换后的新题
  const questionId = draft.value.id
  const subject = activePaper.value?.subject ?? ''
  const grade = activePaper.value?.grade ?? ''
  const text = (draft.value.content ? docToPlainText(draft.value.content) : draft.value.text).trim()
  if (!text) {
    toast('题目还没有文字内容，请先生成题目文档或手动补充题干', 'warning')
    return
  }
  aiBusy.value = kind
  try {
    const route = aiRoute()
    if (!route) {
      toast('请先在「设置」里添加服务商并填写密钥', 'warning', 5200)
      return
    }
    if (kind === 'knowledge') {
      const result = await recommendKnowledge(
        route,
        { text, subject, grade },
        state.knowledge.map((k) => k.name)
      )
      for (const name of result) {
        await addKnowledgePoint(name, subject)
      }
      if (draft.value?.id !== questionId) {
        toast('题目已切换，本次结果未写入', 'warning')
        return
      }
      for (const name of result) {
        if (!draft.value.knowledge.includes(name)) draft.value.knowledge.push(name)
      }
      dirty.value = true
      toast(`AI 推荐了 ${result.length} 个知识点：${result.join('、')}`, 'success', 4200)
    } else {
      const result = await analyzeQuestion(route, {
        text,
        subject,
        grade,
        answer: draft.value.answer
      })
      if (draft.value?.id !== questionId) {
        toast('题目已切换，本次结果未写入', 'warning')
        return
      }
      draft.value.analysis = result
      dirty.value = true
      toast('已生成题目理解，请核对后保存', 'success')
    }
  } catch (error) {
    toast((error as Error).message || 'AI 调用失败', 'error', 5200)
  } finally {
    aiBusy.value = ''
  }
}

/** 题目文档「AI 识别答案」与切割页「添加答案」共用的识别流程，保证两条入口结果一致 */
async function recognizeAnswer(imageDataUrl: string) {
  const route = aiRoute()
  if (!route) throw new Error('请先在「设置」里添加服务商并填写密钥')
  return await recognizeAnswerLayout(route, imageDataUrl)
}

async function recognizeAnswerFromImage(imageDataUrl: string) {
  if (!draft.value) return
  const questionId = draft.value.id
  answerRecognizing.value = true
  try {
    const result = await recognizeAnswer(imageDataUrl)
    if (draft.value?.id !== questionId) {
      toast('题目已切换，本次结果未写入', 'warning')
      return
    }
    const replaced = !!draft.value.answer.trim() || !!draft.value.answerBlocks?.length
    draft.value.answer = result.text
    draft.value.answerBlocks = result.blocks
    dirty.value = true
    const figures = result.figureCount ? `，含 ${result.figureCount} 张插图` : ''
    const head = replaced ? '已用识别结果替换原答案' : '已识别并填入参考答案'
    if (result.warnings.length) {
      toast(`${head}${figures}。需人工确认：${result.warnings.slice(0, 2).join('；')}`, 'warning', 6200)
    } else {
      toast(`${head}${figures}，请核对后保存`, 'success', 4200)
    }
  } catch (error) {
    toast('答案识别失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    answerRecognizing.value = false
  }
}

/** 题目文档「生成答案」：AI 直接写答案文字，覆盖原有参考答案，结果需人工核对 */
async function generateAnswerWithAi() {
  if (!draft.value || answerGenerating.value) return
  const questionId = draft.value.id
  const text = (draft.value.content ? docToPlainText(draft.value.content) : draft.value.text).trim()
  if (!text) {
    toast('题目还没有文字内容，请先生成题目文档或手动补充题干', 'warning')
    return
  }
  const route = aiRoute()
  if (!route) {
    toast('请先在「设置」里添加服务商并填写密钥', 'warning', 5200)
    return
  }
  answerGenerating.value = true
  try {
    const result = await generateAnswer(route, {
      text,
      subject: activePaper.value?.subject ?? '',
      grade: activePaper.value?.grade ?? ''
    })
    if (draft.value?.id !== questionId) {
      toast('题目已切换，本次结果未写入', 'warning')
      return
    }
    const answer = result.trim()
    if (!answer) {
      toast('AI 未返回答案内容，请重试', 'warning')
      return
    }
    draft.value.answer = answer
    // 生成结果是纯文字：清掉原先从答案原图识别出的图文块，避免图文对不上
    draft.value.answerBlocks = undefined
    dirty.value = true
    toast('已生成答案，请仔细检查后保存', 'success', 4200)
  } catch (error) {
    toast('生成答案失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    answerGenerating.value = false
  }
}

function exitAnswerPick() {
  answerPickTargetId.value = null
  resetAnswerFill()
  answerOverwriteTarget.value = null
}

/** 待处理答案区域失效时移除该框并给出提示 */
function validatePendingAnswer() {
  const pending = activePending.value
  if (!pending) {
    answerPickTargetId.value = null
    return
  }
  if (!state.papers.some((paper) => paper.id === pending.paperId)) {
    removePendingAnswer(pending.id)
    exitAnswerPick()
    toast('答案区域信息已失效（原试卷可能已被删除），请回到「题目切割」重新框选', 'warning', 5600)
    return
  }
  const regions = pending.regions
  if (!regions?.length || regions.some((region) => !(region.w > 0) || !(region.h > 0))) {
    removePendingAnswer(pending.id)
    exitAnswerPick()
    toast('答案区域信息不完整，请回到「题目切割」重新框选', 'warning', 5600)
  }
}

/** 打开题目文档（卡片与按钮共用） */
async function openQuestionPaper(question: QuestionSummary) {
  await openQuestion(question)
  if (draft.value?.id === question.id) openPaper()
}

function onQuestionCardClick(question: QuestionSummary) {
  if (activePending.value) {
    answerPickTargetId.value = question.id
    answerFill.error = ''
    return
  }
  if (ui.selectMode) {
    toggleSelect(question.id)
    return
  }
  void openQuestionPaper(question)
}

function startAnswerFill() {
  if (answerFill.busy) return
  const target = answerPickTarget.value
  const pending = activePending.value
  if (!target || !pending) {
    toast('请先在题库中点击一道题目作为目标', 'warning')
    return
  }
  answerFill.error = ''
  if (!aiRoute()) {
    toast('请先在「设置」里添加服务商并填写密钥', 'warning', 5200)
    return
  }
  if (target.answer.trim()) {
    answerOverwriteTarget.value = target
    return
  }
  void runAnswerFill(target.id, pending)
}

function confirmAnswerOverwrite() {
  const target = answerOverwriteTarget.value
  const pending = activePending.value
  answerOverwriteTarget.value = null
  if (target && pending) void runAnswerFill(target.id, pending)
}

function cancelAnswerPick() {
  if (answerFill.busy) return
  const pending = activePending.value
  if (!pending) {
    exitAnswerPick()
    return
  }
  const label = activePendingLabel.value
  removePendingAnswer(pending.id)
  exitAnswerPick()
  const remains = ui.pendingAnswers.length
  toast(remains ? `已取消「${label}」，还有 ${remains} 个答案框待处理` : `已取消「${label}」`, 'info', 2800)
}

function updateContent(doc: ContentDoc) {
  if (!draft.value) return
  draft.value.content = doc
  draft.value.text = docToPlainText(doc)
  dirty.value = true
}

function updateAnswer(value: string) {
  if (!draft.value) return
  draft.value.answer = value
  // 手动编辑按纯文本保存：文字在前，原有图片块保留为附图，避免悄悄丢图
  const figures = (draft.value.answerBlocks ?? []).filter(
    (block): block is AnswerBlock & { type: 'image' } => block.type === 'image'
  )
  draft.value.answerBlocks = figures.length ? [{ type: 'text', text: value }, ...figures] : undefined
  dirty.value = true
}

function updateAnswerBlocks(value: AnswerBlock[]) {
  if (!draft.value) return
  draft.value.answerBlocks = value.length ? value : undefined
  dirty.value = true
}

function updateAnswerImage(value: string) {
  if (!draft.value) return
  const next = value || undefined
  const hadBlocks = !!draft.value.answerBlocks?.length
  // 答案块里的裁剪坐标依赖原图，换图/删图后必须失效，避免按旧坐标截出错图
  if (next !== draft.value.answerImage) draft.value.answerBlocks = undefined
  draft.value.answerImage = next
  dirty.value = true
  if (hadBlocks) {
    toast(
      next === undefined
        ? '已移除答案原图，原有答案块（含插图）已清除'
        : '已更换答案原图，原有答案块（含插图定位）已清除，可重新识别',
      'warning',
      4600
    )
  }
}

function updateAnalysis(value: string) {
  if (!draft.value) return
  draft.value.analysis = value
  dirty.value = true
}

function updateKnowledge(value: string[]) {
  if (!draft.value) return
  draft.value.knowledge = value
  dirty.value = true
}

function updateQuestionType(value: string) {
  if (!draft.value) return
  draft.value.question_type = value
  dirty.value = true
}

function updateDifficulty(value: number) {
  if (!draft.value) return
  draft.value.difficulty = value
  dirty.value = true
}

function requestLayout() {
  if (!draft.value) return
  if (hasDraftContent.value) {
    pendingLayout.value = true
    return
  }
  void runLayout()
}

function relayoutFromPaper() {
  requestLayout()
}

function openPaper() {
  if (!draft.value) return
  if (hasDraftContent.value) {
    const merged = mergeContinuationLines(draft.value.content!)
    if (merged.changed) {
      draft.value.content = merged.doc
      draft.value.text = docToPlainText(merged.doc)
      dirty.value = true
      toast('已合并断行，保存后生效', 'success', 2400)
    }
  }
  paperOpen.value = true
}

async function runLayout() {
  pendingLayout.value = false
  if (!draft.value) return
  const route = aiRoute()
  if (!route) {
    toast('请先在「设置」里添加服务商并填写密钥', 'warning', 5200)
    return
  }
  const question = draft.value
  layoutBusy.value = true
  layoutStatus.value = '正在准备高清题目图…'
  try {
    const recognitionImage = await buildLayoutImage(question)
    layoutStatus.value = '正在用 AI 识别题目…'
    const result = await recognizeQuestionLayout(route, recognitionImage)
    if (!draft.value || draft.value.id !== question.id) return
    draft.value.content = result.content
    draft.value.text = result.text
    dirty.value = true
    const summary = `${result.mathCount} 个公式、${result.figureCount} 个图形`
    if (result.warnings.length) {
      const detail = result.warnings.slice(0, 2).join('；')
      toast(`结构化完成：${summary}。需人工确认：${detail}`, 'warning', 6200)
    } else {
      toast(`结构化完成：${summary}，请对照原图校对`, 'success', 3800)
    }
  } catch (error) {
    toast('结构化识别失败：' + ((error as Error).message || '未知错误'), 'error', 6200)
  } finally {
    layoutBusy.value = false
    layoutStatus.value = ''
  }
}

function startBatchLayout() {
  if (batchLayout.running) {
    toast('已有识别任务进行中，请等待完成或先停止', 'info')
    return
  }
  if (!aiRoute()) {
    toast('请先在「设置」里添加服务商并填写密钥', 'warning', 5200)
    return
  }
  if (!unrecognizedQuestions.value.length) {
    toast('当前筛选结果里没有未识别的题目', 'info')
    return
  }
  pendingBatch.value = true
}

async function runBatchLayout() {
  pendingBatch.value = false
  if (batchLayout.running) return
  await flushDraft(true)
  const targets = [...unrecognizedQuestions.value]
  if (!targets.length) return
  const started = startBatchRecognition(
    targets.map((q) => q.id),
    { withKnowledge: batchKnowledge.value, withAnalysis: batchAnalysis.value }
  )
  if (!started) toast('已有识别任务进行中，请等待完成或先停止', 'info')
}

async function confirmDelete() {
  if (!pendingDelete.value) return
  const id = pendingDelete.value.id
  await deleteQuestion(id)
  if (ui.activeQuestionId === id) {
    ui.activeQuestionId = null
    draft.value = null
    dirty.value = false
  }
  pendingDelete.value = null
  paperOpen.value = false
  toast('已删除该题目', 'success')
}

function moveActive(delta: number): void {
  if (!filtered.value.length) return
  const index = filtered.value.findIndex((question) => question.id === ui.activeQuestionId)
  const next = filtered.value[Math.min(filtered.value.length - 1, Math.max(0, index + delta))]
  if (next) void openQuestionPaper(next)
}

function onKeydown(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    if (draft.value && vueRoute.path === '/library') {
      event.preventDefault()
      void saveDraft()
    }
    return
  }
  if (isTypingTarget(event.target)) return
  if (event.key === 'j' || event.key === 'ArrowDown') {
    event.preventDefault()
    moveActive(1)
    return
  }
  if (event.key === 'k' || event.key === 'ArrowUp') {
    event.preventDefault()
    moveActive(-1)
    return
  }
  if (event.key === 'x' && ui.selectMode && ui.activeQuestionId) {
    event.preventDefault()
    toggleSelect(ui.activeQuestionId)
    return
  }
  if (event.key === 'Enter' && draft.value) {
    event.preventDefault()
    openPaper()
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  // 恢复的页码可能超出当前筛选结果的页数（如期间删了题）
  pageIndex.value = Math.min(Math.max(1, pageIndex.value), totalPages.value)
  validatePendingAnswer()
  const pendingId = ui.pendingPaperId
  if (pendingId == null) return
  ui.pendingPaperId = null
  const question = state.questions.find((q) => q.id === pendingId)
  if (!question) return
  await openQuestion(question)
  openPaper()
})

/** 已停留在题库时，从命令面板再跳转同一道题 */
watch(
  () => ui.pendingPaperId,
  async (pendingId) => {
    if (pendingId == null) return
    ui.pendingPaperId = null
    const question = state.questions.find((q) => q.id === pendingId)
    if (!question) return
    await openQuestion(question)
    openPaper()
  }
)
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (dirty.value) void flushDraft(true)
})
</script>

<template>
  <div
    class="view"
    :class="{ 'answer-picking': !!activePending, 'has-selection': !!ui.exportIds.length || ui.selectMode }"
  >
    <div class="bank-main">
      <div class="filter-bar">
        <div class="filter-row">
          <div class="search-box bank-search">
            <Search :size="15" class="search-icon" />
            <input v-model="keyword" class="search-input" placeholder="搜索题干、答案、知识点、试卷标题…" />
            <button v-if="keyword" class="clear-btn" @click="keyword = ''"><X :size="13" /></button>
          </div>

          <div class="filter-wrap">
            <button
              class="btn btn-sm"
              :class="{ 'btn-primary': filterOpen || activeFilters.length }"
              @click="filterOpen = !filterOpen"
            >
              <Filter :size="13" /> 筛选
              <span v-if="activeFilters.length" class="filter-count">{{ activeFilters.length }}</span>
            </button>

            <div v-if="filterOpen" class="filter-backdrop" @click="filterOpen = false" />
            <div
              v-if="filterOpen"
              class="filter-popover"
              @mousedown="onFilterPopoverDown"
              @change="closeFilterSelect"
              @focusout="closeFilterSelect"
            >
              <div class="filter-grid">
                <label class="filter-field">
                  <span>学科</span>
                  <select v-model="filterSubject" class="select">
                    <option value="">全部学科</option>
                    <option v-for="s in subjectOptions" :key="s">{{ s }}</option>
                  </select>
                </label>
                <label class="filter-field">
                  <span>年级</span>
                  <select v-model="filterGrade" class="select">
                    <option value="">全部年级</option>
                    <option v-for="g in gradeOptions" :key="g">{{ g }}</option>
                  </select>
                </label>
                <label class="filter-field">
                  <span>年份</span>
                  <select v-model="filterYear" class="select">
                    <option value="">全部年份</option>
                    <option v-for="y in years" :key="y" :value="String(y)">{{ y }} 年</option>
                  </select>
                </label>
                <label class="filter-field">
                  <span>题型</span>
                  <select v-model="filterType" class="select">
                    <option value="">全部题型</option>
                    <option v-for="t in QUESTION_TYPES" :key="t">{{ t }}</option>
                  </select>
                </label>
                <label class="filter-field">
                  <span>难度</span>
                  <select v-model="filterDifficulty" class="select">
                    <option value="">全部难度</option>
                    <option v-for="(label, level) in DIFFICULTY_LABELS" :key="level" :value="String(level)">
                      {{ label }}
                    </option>
                  </select>
                </label>
                <label class="filter-field">
                  <span>知识点</span>
                  <select v-model="filterKnowledge" class="select">
                    <option value="">全部知识点</option>
                    <option v-for="k in knowledgeOptions" :key="k">{{ k }}</option>
                  </select>
                </label>
                <label class="filter-field filter-field--wide">
                  <span>出处</span>
                  <select v-model="filterPaper" class="select">
                    <option value="">全部出处</option>
                    <option v-for="p in state.papers" :key="p.id" :value="String(p.id)">{{ p.title }}</option>
                  </select>
                </label>
                <label class="filter-field">
                  <span>排序</span>
                  <select v-model="sortBy" class="select">
                    <option value="order">按录入顺序</option>
                    <option value="new">最新优先</option>
                    <option value="difficulty">难度从高到低</option>
                  </select>
                </label>
              </div>
              <div class="filter-actions">
                <button class="btn btn-ghost btn-sm" @click="resetFilters"><RotateCcw :size="12" /> 重置全部</button>
                <button class="btn btn-primary btn-sm" @click="filterOpen = false">完成</button>
              </div>
            </div>
          </div>

          <button v-if="hasFilters" class="btn btn-ghost btn-sm" @click="resetFilters">
            <RotateCcw :size="12" /> 重置
          </button>

          <div class="toolbar-spacer" />

          <button v-if="batchLayout.running" class="btn btn-ghost btn-sm" @click="requestStopBatchRecognition">
            <X :size="12" /> 停止
          </button>
          <button
            class="btn btn-sm"
            :disabled="batchLayout.running || !unrecognizedQuestions.length"
            @click="startBatchLayout"
          >
            {{
              batchLayout.running
                ? `识别中 ${batchLayout.done}/${batchLayout.total}`
                : `一键识别 (${unrecognizedQuestions.length})`
            }}
          </button>
        </div>

        <div v-if="activeFilters.length" class="filter-chips">
          <button v-for="chip in activeFilters" :key="chip.label" class="filter-chip" @click="chip.clear">
            {{ chip.label }}
            <X :size="11" />
          </button>
          <button class="filter-clear" @click="resetFilters">清除全部</button>
        </div>
      </div>

      <div class="list-header">
        <div class="hint">
          共 <strong style="color: var(--text)">{{ filtered.length }}</strong> 道题
          <span v-if="ui.exportIds.length"> · 已选 {{ ui.exportIds.length }} 道</span>
          <span v-if="ui.selectMode && !activePending"> · 选择模式：点击题目加入或移出导出</span>
        </div>
        <div v-if="filtered.length" class="hint">
          第 {{ (pageIndex - 1) * pageSize + 1 }}–{{ Math.min(pageIndex * pageSize, filtered.length) }} 条
        </div>
      </div>

      <div class="bank-content">
        <div v-if="!state.questions.length" class="empty">
          <div class="empty-icon"><Filter :size="24" /></div>
          <div class="empty-title">题库是空的</div>
          <div class="empty-desc">
            导入一份 PDF、Word 或图片试卷并完成题目切割后，题目会自动进入这里，可检索、编辑与导出。
          </div>
          <button class="btn btn-primary" @click="router.push('/papers')">去导入试卷</button>
        </div>

        <div v-else-if="!filtered.length" class="empty">
          <div class="empty-icon"><Search :size="24" /></div>
          <div class="empty-title">没有匹配的题目</div>
          <div class="empty-desc">尝试更换关键词，或减少筛选条件。</div>
          <button class="btn" @click="resetFilters"><RotateCcw :size="14" /> 重置筛选</button>
        </div>

        <div v-else class="q-list">
          <article
            v-for="question in paged"
            :key="question.id"
            class="q-row"
            :class="{
              selected: ui.exportIds.includes(question.id),
              'answer-target': !!activePending && answerPickTargetId === question.id
            }"
            @click="onQuestionCardClick(question)"
          >
            <header class="q-row-head">
              <span class="badge" :class="TYPE_BADGE_CLASS[question.question_type] || 'badge-gray'">{{
                question.question_type
              }}</span>
              <div class="q-row-tags">
                <span v-for="name in question.knowledge.slice(0, 3)" :key="name" class="chip q-chip">
                  <Tag :size="10" /> {{ name }}
                </span>
                <span v-if="question.knowledge.length > 3" class="chip q-chip"
                  >+{{ question.knowledge.length - 3 }}</span
                >
                <span class="chip q-chip"><Star :size="10" /> {{ difficultyLabel(question.difficulty) }}</span>
                <span v-if="question.answer.trim()" class="badge badge-amber">已有答案</span>
                <span v-if="recognizingIds.has(question.id)" class="badge badge-indigo">
                  <Loader2 :size="10" class="spin" /> 识别中
                </span>
                <span v-else-if="!question.has_content" class="badge badge-gray">未识别</span>
                <span class="badge badge-indigo">{{ questionLabelOf(question) }}</span>
              </div>
            </header>

            <div
              class="q-row-text"
              v-html="
                question.text
                  ? renderMathText(question.text)
                  : '<span style=\'color:#a2a9b8\'>（暂无题干文字，可打开题目文档生成）</span>'
              "
            ></div>

            <footer class="q-row-foot">
              <span class="q-foot-item q-foot-paper" :title="paperOf(question)?.title || '未关联试卷'">
                <FileText :size="12" />
                <span class="q-foot-text">{{ paperOf(question)?.title || '未关联试卷' }}</span>
              </span>
              <span class="q-foot-item q-foot-date">{{ formatDate(question.created_at) }}</span>
              <div class="q-row-actions" @click.stop>
                <button class="btn btn-ghost btn-icon q-delete" title="删除题目" @click="pendingDelete = question">
                  <Trash2 :size="15" />
                </button>
                <button class="btn btn-ghost btn-icon" title="查看原图" @click="previewImage(question)">
                  <Eye :size="15" />
                </button>
                <button class="btn btn-sm" @click="openQuestionPaper(question)">
                  <FileText :size="12" /> 打开题目文档
                </button>
              </div>
            </footer>
          </article>
        </div>

        <div v-if="totalPages > 1" class="pager">
          <button class="btn btn-sm" :disabled="pageIndex <= 1" @click="pageIndex = Math.max(1, pageIndex - 1)">
            <ChevronLeft :size="13" /> 上一页
          </button>
          <span class="hint">第 {{ pageIndex }} / {{ totalPages }} 页</span>
          <button
            class="btn btn-sm"
            :disabled="pageIndex >= totalPages"
            @click="pageIndex = Math.min(totalPages, pageIndex + 1)"
          >
            下一页 <ChevronRight :size="13" />
          </button>
        </div>
      </div>

      <div v-if="ui.selectMode || ui.exportIds.length" class="selection-bar">
        <span class="selection-count"
          >已选 <strong>{{ ui.exportIds.length }}</strong> 道题</span
        >
        <button class="btn btn-ghost btn-sm" @click="selectAllVisible">全选结果</button>
        <button class="btn btn-sm" title="按题型分组创建组卷草稿" @click="goCompose">
          <Layers :size="13" /> 去组卷
        </button>
        <button class="btn btn-primary btn-sm" @click="goExport">导出所选 <ArrowRight :size="13" /></button>
      </div>
    </div>

    <AppModal v-if="pendingDelete" title="删除这道题目？" @close="pendingDelete = null">
      <template #description>题目图片与文字记录将被移除，无法恢复。</template>
      <div class="hint">{{ snippet(pendingDelete.text || '（无文字）') }}</div>
      <template #actions>
        <button class="btn" @click="pendingDelete = null">取消</button>
        <button class="btn btn-danger" @click="confirmDelete"><Trash2 :size="14" /> 确认删除</button>
      </template>
    </AppModal>

    <AppModal v-if="pendingLayout" title="重新识别这道题？" :z-index="1060" @close="pendingLayout = false">
      <template #description>当前的结构化内容会被新的识别结果覆盖，原图与答案不受影响。</template>
      <template #actions>
        <button class="btn" @click="pendingLayout = false">取消</button>
        <button class="btn btn-primary" @click="runLayout">重新识别</button>
      </template>
    </AppModal>

    <AppModal v-if="pendingBatch" title="一键识别未识别的题目？" @close="pendingBatch = false">
      <template #description>
        将对 {{ unrecognizedQuestions.length }} 道未识别题目逐题用 AI 生成题目文档，可随时停止。
      </template>
      <div class="batch-options">
        <label class="batch-option">
          <input v-model="batchKnowledge" type="checkbox" />
          <span>
            <strong>同时生成知识点</strong>
            <em>识别后调用 AI 推荐知识点，并写入题目与知识点库</em>
          </span>
        </label>
        <label class="batch-option">
          <input v-model="batchAnalysis" type="checkbox" />
          <span>
            <strong>同时生成题目理解</strong>
            <em>识别后调用 AI 生成题目理解，便于备课与讲解</em>
          </span>
        </label>
      </div>
      <template #actions>
        <button class="btn" @click="pendingBatch = false">取消</button>
        <button class="btn btn-primary" @click="runBatchLayout"><Sparkles :size="14" /> 开始识别</button>
      </template>
    </AppModal>

    <div v-if="activePending" class="answer-pick-bar">
      <div class="answer-pick-main">
        <div class="answer-pick-mode">
          <Sparkles :size="13" />
          正在为 <span class="answer-pick-tag">{{ activePendingLabel }}</span> 寻找题目
          <span class="answer-pick-source">
            <template v-if="activePending.regions.length > 1"> {{ activePending.regions.length }} 个区域 · </template>
            第 {{ activePending.regions[0]?.page ?? 1 }} 页 · 「{{ answerPickPaper?.title || '已删除的试卷' }}」
          </span>
          <span v-if="ui.pendingAnswers.length > 1" class="answer-pick-count"
            >共 {{ ui.pendingAnswers.length }} 个答案框待处理</span
          >
        </div>
        <div v-if="answerFill.busy" class="answer-pick-progress">
          <Loader2 :size="13" class="spin" />
          <span>{{ answerFill.step || '正在处理…' }}</span>
        </div>
        <div v-else-if="answerFill.error" class="answer-pick-error">{{ answerFill.error }}</div>
        <div v-else class="answer-pick-target">
          {{ answerPickSummary || '点击下方任意题目卡片，选中要填入答案的题目' }}
        </div>
      </div>
      <div class="answer-pick-actions">
        <button class="btn btn-ghost btn-sm" :disabled="answerFill.busy" @click="cancelAnswerPick">取消</button>
        <button
          class="btn btn-primary btn-sm"
          :disabled="!answerPickTargetId || answerFill.busy"
          @click="startAnswerFill"
        >
          <Loader2 v-if="answerFill.busy" :size="13" class="spin" />
          <Sparkles v-else :size="13" />
          识别并填入
        </button>
      </div>
    </div>

    <AppModal v-if="answerOverwriteTarget" title="覆盖已有答案？" @close="answerOverwriteTarget = null">
      <template #description> 「{{ answerOverwriteLabel }}」已有参考答案，识别结果将覆盖原答案。 </template>
      <div class="hint">{{ snippet(answerOverwriteTarget.text || '（无题干文字）') }}</div>
      <template #actions>
        <button class="btn" @click="answerOverwriteTarget = null">取消</button>
        <button class="btn btn-primary" @click="confirmAnswerOverwrite"><Sparkles :size="14" /> 覆盖并识别</button>
      </template>
    </AppModal>

    <QuestionPaperView
      v-if="paperOpen && draft"
      :model-value="editorContent"
      :image="paperImage"
      :title="paperTitle"
      :dirty="dirty"
      :answer="draft.answer"
      :answer-blocks="draft.answerBlocks || []"
      :answer-image="draft.answerImage || ''"
      :analysis="draft.analysis"
      :knowledge="draft.knowledge"
      :question-type="draft.question_type"
      :difficulty="draft.difficulty"
      :ai-busy="aiBusy"
      :answer-recognizing="answerRecognizing"
      :answer-generating="answerGenerating"
      :recognizing="layoutBusy"
      :recognize-status="layoutStatus"
      :background-recognizing="recognizingIds.has(draft.id)"
      :subject="paperOf(draft)?.subject"
      :grade="paperOf(draft)?.grade"
      @update:model-value="updateContent"
      @update:answer="updateAnswer"
      @update:answer-image="updateAnswerImage"
      @update:answer-blocks="updateAnswerBlocks"
      @update:analysis="updateAnalysis"
      @update:knowledge="updateKnowledge"
      @update:question-type="updateQuestionType"
      @update:difficulty="updateDifficulty"
      @recognize-answer="recognizeAnswerFromImage"
      @generate-answer="generateAnswerWithAi"
      @ai="runAi"
      @save="saveDraft()"
      @relayout="relayoutFromPaper"
      @close="paperOpen = false"
    />

    <ExportDialog v-if="ui.exportOpen" @close="ui.exportOpen = false" />

    <AppModal v-if="imagePreview" title="题目图片预览" :width="720" @close="imagePreview = ''">
      <img :src="imagePreview" style="width: 100%; border-radius: 8px; border: 1px solid var(--border)" />
    </AppModal>
  </div>
</template>

<style scoped>
.bank-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.filter-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 16px;
  background: #fff;
  border-bottom: 1px solid var(--border);
}
.filter-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.batch-options {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.batch-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fafbfe;
  cursor: pointer;
}
.batch-option:hover {
  border-color: #c9c4f7;
}
.batch-option input {
  flex-shrink: 0;
  margin: 2px 0 0;
  accent-color: #5b52ea;
}
.batch-option strong {
  display: block;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 600;
}
.batch-option em {
  display: block;
  margin-top: 2px;
  color: var(--text-3);
  font-size: 11.5px;
  font-style: normal;
  line-height: 1.5;
}
.list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 18px 0;
}
.bank-content {
  flex: 1;
  overflow: auto;
  padding: 12px 18px 24px;
}
.q-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.q-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  transition:
    border-color 0.15s,
    box-shadow 0.15s,
    background 0.15s;
}
.q-row:hover {
  border-color: #c7cbf5;
  box-shadow: var(--shadow);
}
.q-row.selected {
  border-color: #6366f1;
  background: #f6f6ff;
  box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.16);
}
.q-row.answer-target {
  border-color: #6366f1;
  background: var(--accent-soft);
  box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.22);
}
.q-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.q-row-tags {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.q-chip {
  height: 20px;
  font-size: 11px;
}
.q-row-text {
  font-size: 13px;
  color: var(--text);
  line-height: 1.7;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.q-row-text :deep(.katex) {
  font-size: 1.02em;
}
.q-row-text :deep(.katex-display) {
  margin: 0.25em 0;
}
.q-row-foot {
  display: flex;
  align-items: center;
  gap: 14px;
  padding-top: 8px;
  border-top: 1px dashed #eef0f5;
  color: var(--text-3);
  font-size: 11.5px;
}
.q-foot-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.q-foot-item svg {
  flex: none;
}
/* 试卷名可长可短：占剩余空间并在过长时省略，日期与按钮不参与压缩 */
.q-foot-paper {
  flex: 1 1 auto;
}
.q-foot-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.q-foot-date {
  flex: none;
}
.q-row-actions {
  margin-left: auto;
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}
.q-delete {
  color: var(--zt-state-error);
}
.q-delete:hover {
  background: var(--zt-state-error-tertiary);
  color: var(--zt-state-error);
}
.view.answer-picking .bank-content {
  padding-bottom: 118px;
}
.answer-pick-bar {
  position: fixed;
  left: 50%;
  bottom: 18px;
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 16px;
  width: min(920px, calc(100vw - 48px));
  padding: 10px 14px;
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  box-shadow: 0 12px 32px rgba(20, 28, 48, 0.18);
  transform: translateX(-50%);
}
.answer-pick-main {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}
.answer-pick-mode {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--accent-dark);
}
.answer-pick-source {
  margin-left: 4px;
  overflow: hidden;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.answer-pick-tag {
  flex-shrink: 0;
  padding: 0 6px;
  font-size: 11.5px;
  line-height: 18px;
  color: #b45309;
  background: #fef3c7;
  border: 1px solid #f3d9a4;
  border-radius: 999px;
}
.answer-pick-count {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-3);
  white-space: nowrap;
}
.answer-pick-target {
  overflow: hidden;
  font-size: 12px;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.answer-pick-progress {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--accent);
}
.answer-pick-error {
  overflow: hidden;
  font-size: 12px;
  color: var(--danger);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.answer-pick-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}
.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 22px 0 8px;
}
.spin {
  animation: spin 0.8s linear infinite;
}
.bank-main {
  position: relative;
}
.bank-search {
  width: 300px;
  flex-shrink: 1;
  min-width: 180px;
}
.filter-wrap {
  position: relative;
}
.filter-count {
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  margin-left: 2px;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-size: 9.5px;
  display: inline-grid;
  place-items: center;
}
.filter-backdrop {
  position: fixed;
  inset: 0;
  z-index: 20;
}
.filter-popover {
  position: absolute;
  left: 0;
  top: calc(100% + 8px);
  z-index: 21;
  width: min(560px, calc(100vw - 40px));
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: #fff;
  box-shadow: var(--shadow-lg);
}
.filter-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.filter-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-3);
}
.filter-field--wide {
  grid-column: span 2;
}
.filter-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px dashed var(--border);
}
.filter-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid #d9def0;
  border-radius: 12px;
  background: #f6f7ff;
  color: var(--accent);
  font-size: 11.5px;
}
.filter-clear {
  border: 0;
  background: transparent;
  color: var(--text-3);
  font-size: 11.5px;
}
.selection-bar {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 15;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.97);
  box-shadow: var(--shadow-lg);
  white-space: nowrap;
}
.selection-count {
  padding-right: 4px;
  font-size: 12.5px;
  color: var(--text-2);
}
.has-selection .bank-content {
  padding-bottom: 64px;
}
</style>
