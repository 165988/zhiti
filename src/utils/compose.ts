import {
  DIFFICULTY_LABELS,
  QUESTION_TYPES,
  difficultyLabel,
  type ComposeAnswerFields,
  type ComposeExportOptions,
  type ComposeFontSize,
  type ComposeHeaderFlags,
  type ComposeItem,
  type ComposePageSize,
  type ComposePaper,
  type ComposeSection,
  type ComposeVolume,
  type Paper,
  type QuestionSummary
} from '../types'

/* ------------------------------------------------------------------ */
/* 常量与文案                                                          */
/* ------------------------------------------------------------------ */

export const COMPOSE_STORAGE_KEY = 'compose.papers'
export const COMPOSE_STATE_VERSION = 1

export const COMPOSE_PAGE_SIZE_OPTIONS: { value: ComposePageSize; label: string; hint: string }[] = [
  { value: 'A4', label: 'A4（纵版）', hint: '210 × 297 mm 单栏' },
  { value: '16K', label: '16K（纵版）', hint: '195 × 270 mm 单栏' },
  { value: 'A4_2COL', label: 'A4 横版双栏', hint: '297 × 210 mm 双栏' },
  { value: 'A3_2COL', label: 'A3 横版双栏', hint: '420 × 297 mm 双栏' },
  { value: 'B4_2COL', label: 'B4 横版双栏', hint: '364 × 257 mm 双栏' },
  { value: '8K_2COL', label: '8K 横版双栏', hint: '370 × 260 mm 双栏' }
]

export const COMPOSE_FONT_SIZE_OPTIONS: { value: ComposeFontSize; label: string; pt: number; scale: number }[] = [
  { value: 'wuhao', label: '五号（10.5pt）', pt: 10.5, scale: 1 },
  { value: 'xiaosi', label: '小四（12pt）', pt: 12, scale: 12 / 10.5 },
  { value: 'sihao', label: '四号（14pt）', pt: 14, scale: 14 / 10.5 },
  { value: 'sanhao', label: '三号（16pt）', pt: 16, scale: 16 / 10.5 }
]

export const COMPOSE_ANSWER_POSITION_OPTIONS: { value: ComposeExportOptions['answerPosition']; label: string }[] = [
  { value: 'none', label: '不显示' },
  { value: 'afterQuestion', label: '题后' },
  { value: 'endOfPaper', label: '卷尾' }
]

export const COMPOSE_SOURCE_POSITION_OPTIONS: { value: ComposeExportOptions['sourcePosition']; label: string }[] = [
  { value: 'none', label: '不显示' },
  { value: 'beforeContent', label: '题文前' },
  { value: 'withAnswer', label: '答案处' }
]

export const COMPOSE_HEADER_FLAG_OPTIONS: { key: keyof ComposeHeaderFlags; label: string }[] = [
  { key: 'mainTitle', label: '主标题' },
  { key: 'subTitle', label: '副标题' },
  { key: 'secretMark', label: '保密标记' },
  { key: 'examInfo', label: '试卷信息栏' },
  { key: 'studentInfo', label: '考生输入栏' },
  { key: 'scoreTable', label: '誊分栏' },
  { key: 'notice', label: '注意事项' },
  { key: 'volumeSection', label: '分卷及注释' },
  { key: 'sectionTitle', label: '大题及注释' },
  { key: 'sectionScoreArea', label: '大题评分区' }
]

export const COMPOSE_ANSWER_FIELD_OPTIONS: { key: keyof ComposeAnswerFields; label: string }[] = [
  { key: 'difficulty', label: '难度' },
  { key: 'knowledge', label: '知识点' },
  { key: 'answer', label: '答案' },
  { key: 'explanation', label: '解析' }
]

/** 组卷正文基准字号（pt）：与小四对齐，字号选项按比例缩放 */
export const COMPOSE_FONT_SCALE: Record<ComposeFontSize, number> = {
  wuhao: 1,
  xiaosi: 12 / 10.5,
  sihao: 14 / 10.5,
  sanhao: 16 / 10.5
}

/* ------------------------------------------------------------------ */
/* 工厂与默认值                                                        */
/* ------------------------------------------------------------------ */

let idSeq = 0

export function composeId(prefix: string): string {
  idSeq += 1
  return `${prefix}_${Date.now().toString(36)}_${idSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function nowIso(): string {
  return new Date().toISOString()
}

export function defaultComposeFlags(): ComposeHeaderFlags {
  return {
    mainTitle: true,
    subTitle: true,
    secretMark: false,
    examInfo: true,
    studentInfo: true,
    scoreTable: false,
    notice: false,
    volumeSection: false,
    sectionTitle: true,
    sectionScoreArea: false
  }
}

export function defaultComposeAnswerFields(): ComposeAnswerFields {
  return { difficulty: false, knowledge: false, answer: true, explanation: false }
}

export function defaultComposeOptions(): ComposeExportOptions {
  return {
    pageSize: 'A4',
    fontSize: 'xiaosi',
    answerPosition: 'none',
    answerFields: defaultComposeAnswerFields(),
    sourcePosition: 'none',
    fileName: ''
  }
}

export function createComposeVolume(title = '', note = ''): ComposeVolume {
  return { id: composeId('vol'), title, note }
}

export function createComposeSection(volumeId: string, title: string, note = ''): ComposeSection {
  return { id: composeId('sec'), volumeId, title, note }
}

export function createComposePaper(input: Partial<ComposePaper> = {}): ComposePaper {
  const now = nowIso()
  const volume = createComposeVolume('')
  const paper: ComposePaper = {
    id: input.id ?? composeId('paper'),
    title: input.title ?? '未命名组卷',
    subtitle: input.subtitle ?? '',
    secretMark: input.secretMark ?? '保密★启用前',
    examDuration: input.examDuration ?? '',
    examRange: input.examRange ?? '',
    proposer: input.proposer ?? '',
    notice: input.notice ?? '',
    flags: { ...defaultComposeFlags(), ...(input.flags ?? {}) },
    volumes: input.volumes?.length ? input.volumes : [volume],
    sections: input.sections ?? [],
    items: input.items ?? [],
    options: {
      ...defaultComposeOptions(),
      ...(input.options ?? {}),
      answerFields: { ...defaultComposeAnswerFields(), ...(input.options?.answerFields ?? {}) }
    },
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now
  }
  ensureComposeStructure(paper)
  return paper
}

/* ------------------------------------------------------------------ */
/* 中文序号与小标题                                                     */
/* ------------------------------------------------------------------ */

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']

/** 1→一、10→十、11→十一、21→二十一（够组卷题号/大题序号使用） */
export function chineseNumeral(value: number): string {
  const n = Math.max(1, Math.floor(value))
  if (n < 10) return CN_DIGITS[n]
  if (n === 10) return '十'
  if (n < 20) return `十${CN_DIGITS[n - 10]}`
  if (n < 100) {
    const tens = Math.floor(n / 10)
    const ones = n % 10
    return `${CN_DIGITS[tens]}十${ones ? CN_DIGITS[ones] : ''}`
  }
  return String(n)
}

const SECTION_PREFIX = /^\s*(?:[一二三四五六七八九十百]+|\d+)\s*[、.．)）]\s*/

/** 去掉大题标题前的「一、」等序号，得到题型名（用于自动按题型归组） */
export function stripSectionNumber(title: string): string {
  return title.replace(SECTION_PREFIX, '').trim()
}

/** 试卷内所有分卷与大题的标准遍历顺序：先分卷顺序，再各大题顺序 */
export function orderedVolumes(paper: ComposePaper): { volume: ComposeVolume; sections: ComposeSection[] }[] {
  const volumes = paper.volumes.length ? paper.volumes : [createComposeVolume('')]
  const firstId = volumes[0].id
  const validIds = new Set(volumes.map((volume) => volume.id))
  return volumes.map((volume) => ({
    volume,
    sections: paper.sections.filter(
      (section) => (validIds.has(section.volumeId) ? section.volumeId : firstId) === volume.id
    )
  }))
}

/** 保证至少有一个分卷、大题都挂在有效分卷下、题目不重复且大题存在 */
export function ensureComposeStructure(paper: ComposePaper): void {
  if (!paper.volumes.length) paper.volumes.push(createComposeVolume(''))
  const volumeIds = new Set(paper.volumes.map((volume) => volume.id))
  const firstVolumeId = paper.volumes[0].id
  for (const section of paper.sections) {
    if (!volumeIds.has(section.volumeId)) section.volumeId = firstVolumeId
  }
  const sectionIds = new Set(paper.sections.map((section) => section.id))
  const seen = new Set<number>()
  paper.items = paper.items.filter((item) => {
    if (!sectionIds.has(item.sectionId) || seen.has(item.questionId)) return false
    seen.add(item.questionId)
    return true
  })
}

/* ------------------------------------------------------------------ */
/* 分值                                                                */
/* ------------------------------------------------------------------ */

export function roundScore(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0.5
  return Math.min(999, Math.max(0.5, Math.round(n * 2) / 2))
}

export function formatScore(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/** 新加入题目的默认分值：选择题 3 分，其余 5 分（可按题型一键调整） */
export function defaultComposeScore(questionType?: string): number {
  const type = (questionType ?? '').trim()
  if (type === '单选题' || type === '多选题' || type === '判断题') return 3
  return 5
}

export function sectionScore(paper: ComposePaper, sectionId: string): number {
  return paper.items.filter((item) => item.sectionId === sectionId).reduce((sum, item) => sum + item.score, 0)
}

export function sectionItemCount(paper: ComposePaper, sectionId: string): number {
  return paper.items.filter((item) => item.sectionId === sectionId).length
}

export function composeTotalScore(paper: ComposePaper): number {
  return paper.items.reduce((sum, item) => sum + item.score, 0)
}

/** 全卷题目按空位均分到目标总分（如 100）：整数分配，余数依次 +1 */
export function distributeScores(count: number, target = 100): number[] {
  if (count <= 0) return []
  const total = Math.max(count, Math.round(target))
  const base = Math.floor(total / count)
  const remainder = total - base * count
  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0))
}

/** 按渲染顺序（分卷→大题→题目）取题目条目 */
export function orderedItems(paper: ComposePaper): ComposeItem[] {
  const result: ComposeItem[] = []
  for (const { sections } of orderedVolumes(paper)) {
    for (const section of sections) {
      for (const item of paper.items) {
        if (item.sectionId === section.id) result.push(item)
      }
    }
  }
  return result
}

/** 把全卷分值改为「平均分配到目标分」 */
export function applyEvenScores(paper: ComposePaper, target = 100): void {
  const items = orderedItems(paper)
  const scores = distributeScores(items.length, target)
  const byQuestion = new Map(items.map((item, index) => [item.questionId, scores[index]]))
  for (const item of paper.items) {
    const next = byQuestion.get(item.questionId)
    if (next !== undefined) item.score = next
  }
  paper.updatedAt = nowIso()
}

/** 某一大题内所有题目统一设为同一个分值 */
export function setSectionPerScore(paper: ComposePaper, sectionId: string, score: number): void {
  const value = roundScore(score)
  for (const item of paper.items) {
    if (item.sectionId === sectionId) item.score = value
  }
  paper.updatedAt = nowIso()
}

/** 距离目标总分还差多少分（目标 100） */
export function distanceToTarget(paper: ComposePaper, target = 100): number {
  return Math.round((target - composeTotalScore(paper)) * 2) / 2
}

/* ------------------------------------------------------------------ */
/* 增删题目与结构                                                      */
/* ------------------------------------------------------------------ */

/** 按题型自动建立/查找大题并加入题目；返回实际新增的题目 id（已存在则跳过） */
export function addQuestionsToCompose(
  paper: ComposePaper,
  questions: QuestionSummary[],
  target: 'auto' | string = 'auto'
): number[] {
  ensureComposeStructure(paper)
  const existing = new Set(paper.items.map((item) => item.questionId))
  const added: number[] = []
  for (const question of questions) {
    if (existing.has(question.id)) continue
    let sectionId = ''
    if (target !== 'auto' && paper.sections.some((section) => section.id === target)) {
      sectionId = target
    }
    if (!sectionId) {
      const type = (question.question_type || '其他').trim() || '其他'
      const matched = paper.sections.find((section) => stripSectionNumber(section.title) === type)
      if (matched) {
        sectionId = matched.id
      } else {
        const section = createComposeSection(
          paper.volumes[0].id,
          `${chineseNumeral(paper.sections.length + 1)}、${type}`
        )
        paper.sections.push(section)
        sectionId = section.id
      }
    }
    paper.items.push({ questionId: question.id, sectionId, score: defaultComposeScore(question.question_type) })
    existing.add(question.id)
    added.push(question.id)
  }
  if (added.length) paper.updatedAt = nowIso()
  return added
}

export function removeComposeItem(paper: ComposePaper, questionId: number): void {
  paper.items = paper.items.filter((item) => item.questionId !== questionId)
  paper.updatedAt = nowIso()
}

/** 在大题内上移/下移题目（跨大题排序通过移动题目所属大题实现） */
export function moveComposeItem(paper: ComposePaper, questionId: number, delta: -1 | 1): boolean {
  const target = paper.items.find((item) => item.questionId === questionId)
  if (!target) return false
  const sectionQuestions = paper.items
    .filter((item) => item.sectionId === target.sectionId)
    .map((item) => item.questionId)
  const position = sectionQuestions.indexOf(questionId)
  const swapId = sectionQuestions[position + delta]
  if (position < 0 || swapId === undefined) return false
  // 交换扁平数组中的两题，保持大题内的相对顺序
  const a = paper.items.findIndex((item) => item.questionId === questionId)
  const b = paper.items.findIndex((item) => item.questionId === swapId)
  if (a < 0 || b < 0) return false
  const temp = paper.items[a]
  paper.items[a] = paper.items[b]
  paper.items[b] = temp
  paper.updatedAt = nowIso()
  return true
}

/** 把题目迁移到另一大题（追加到末尾） */
export function moveComposeItemToSection(paper: ComposePaper, questionId: number, sectionId: string): boolean {
  const item = paper.items.find((entry) => entry.questionId === questionId)
  if (!item || item.sectionId === sectionId || !paper.sections.some((section) => section.id === sectionId)) return false
  item.sectionId = sectionId
  paper.updatedAt = nowIso()
  return true
}

/** 新增大题（自动带中文序号 + 新大题） */
export function addComposeSection(paper: ComposePaper, volumeId?: string, title?: string): ComposeSection {
  ensureComposeStructure(paper)
  const targetVolume = paper.volumes.find((volume) => volume.id === volumeId) ?? paper.volumes[0]
  const section = createComposeSection(targetVolume.id, title ?? `${chineseNumeral(paper.sections.length + 1)}、新大题`)
  paper.sections.push(section)
  paper.updatedAt = nowIso()
  return section
}

/** 删除大题连同其下题目 */
export function removeComposeSection(paper: ComposePaper, sectionId: string): void {
  paper.sections = paper.sections.filter((section) => section.id !== sectionId)
  paper.items = paper.items.filter((item) => item.sectionId !== sectionId)
  paper.updatedAt = nowIso()
}

/** 新增分卷（第Ⅰ卷/第Ⅱ卷…） */
export function addComposeVolume(paper: ComposePaper, title?: string): ComposeVolume {
  const roman = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ', 'Ⅹ']
  const index = Math.min(paper.volumes.length, roman.length - 1)
  const volume = createComposeVolume(title ?? `第${roman[index]}卷`)
  paper.volumes.push(volume)
  paper.updatedAt = nowIso()
  return volume
}

/** 移动大题到另一分卷（可选调整大题数组顺序） */
export function moveComposeSection(
  paper: ComposePaper,
  sectionId: string,
  volumeId: string,
  delta: -1 | 0 | 1 = 0
): boolean {
  const section = paper.sections.find((entry) => entry.id === sectionId)
  if (!section) return false
  if (!paper.volumes.some((volume) => volume.id === volumeId)) return false
  section.volumeId = volumeId
  if (delta) {
    const siblings = paper.sections.filter((entry) => entry.volumeId === volumeId)
    const index = siblings.indexOf(section)
    const swap = siblings[index + delta]
    if (swap) {
      const a = paper.sections.indexOf(section)
      const b = paper.sections.indexOf(swap)
      paper.sections[a] = swap
      paper.sections[b] = section
    }
  }
  paper.updatedAt = nowIso()
  return true
}

/** 删除分卷：其下大题与题目一并移除（至少保留一个分卷） */
export function removeComposeVolume(paper: ComposePaper, volumeId: string): void {
  if (paper.volumes.length <= 1) return
  paper.volumes = paper.volumes.filter((volume) => volume.id !== volumeId)
  const removedSections = new Set(
    paper.sections.filter((section) => section.volumeId === volumeId).map((section) => section.id)
  )
  paper.sections = paper.sections.filter((section) => !removedSections.has(section.id))
  paper.items = paper.items.filter((item) => !removedSections.has(item.sectionId))
  ensureComposeStructure(paper)
  paper.updatedAt = nowIso()
}

/* ------------------------------------------------------------------ */
/* 编号与考试信息                                                      */
/* ------------------------------------------------------------------ */

/** 全卷连续编号：questionId → 题号（1 起） */
export function composeSerials(paper: ComposePaper): Map<number, number> {
  const serials = new Map<number, number>()
  let serial = 0
  for (const { sections } of orderedVolumes(paper)) {
    for (const section of sections) {
      for (const item of paper.items) {
        if (item.sectionId !== section.id) continue
        serial += 1
        serials.set(item.questionId, serial)
      }
    }
  }
  return serials
}

/** 考试信息栏：考试时间 · 满分 · 考试范围 · 命题人 */
export function examInfoLine(paper: ComposePaper, totalScore = composeTotalScore(paper)): string {
  const parts: string[] = []
  if (paper.examDuration.trim()) parts.push(`考试时间：${paper.examDuration.trim()}`)
  if (totalScore > 0) parts.push(`满分：${formatScore(totalScore)}分`)
  if (paper.examRange.trim()) parts.push(`考试范围：${paper.examRange.trim()}`)
  if (paper.proposer.trim()) parts.push(`命题人：${paper.proposer.trim()}`)
  return parts.join('　')
}

/** 来源标签：题目所属原始试卷标题 */
export function sourceLabelOf(question: QuestionSummary, papers: Paper[]): string {
  if (question.paper_id == null) return ''
  const found = papers.find((paper) => paper.id === question.paper_id)
  return found?.title ? `来源：${found.title}` : ''
}

/* ------------------------------------------------------------------ */
/* 试卷分析                                                            */
/* ------------------------------------------------------------------ */

export interface ComposeTypeDatum {
  type: string
  count: number
  score: number
}

export interface ComposeDifficultyDatum {
  label: string
  count: number
}

export interface ComposeDetailRow {
  serial: number
  questionId: number
  questionType: string
  difficulty: number
  difficultyLabel: string
  knowledge: string[]
  score: number
  sectionId: string
  sectionTitle: string
  missing: boolean
}

export interface ComposeAnalysis {
  count: number
  totalScore: number
  missingCount: number
  avgDifficulty: number | null
  difficultyLabel: string
  typeDist: ComposeTypeDatum[]
  difficultyDist: ComposeDifficultyDatum[]
  details: ComposeDetailRow[]
}

/** 整体难度文案：按全卷已存在题目的平均难度定档 */
export function composeDifficultyLabel(avg: number | null): string {
  if (avg == null) return '暂无数据'
  if (avg <= 1.75) return '简单'
  if (avg <= 2.5) return '中等'
  if (avg <= 3.25) return '较难'
  return '很难'
}

export function analyzeCompose(paper: ComposePaper, questionMap: Map<number, QuestionSummary>): ComposeAnalysis {
  const typeMap = new Map<string, ComposeTypeDatum>()
  const difficultyMap = new Map<string, ComposeDifficultyDatum>()
  const details: ComposeDetailRow[] = []
  let serial = 0
  let totalScore = 0
  let difficultySum = 0
  let difficultyCount = 0
  let missingCount = 0

  for (const { sections } of orderedVolumes(paper)) {
    for (const section of sections) {
      for (const item of paper.items) {
        if (item.sectionId !== section.id) continue
        serial += 1
        totalScore += item.score
        const question = questionMap.get(item.questionId)
        const missing = !question
        if (missing) missingCount += 1
        const questionType = question?.question_type || '其他'
        const level = question ? question.difficulty : 0
        const levelLabel = question ? difficultyLabel(level) : '未设置'
        if (question) {
          difficultySum += level
          difficultyCount += 1
        }
        const typeDatum = typeMap.get(questionType) ?? { type: questionType, count: 0, score: 0 }
        typeDatum.count += 1
        typeDatum.score += item.score
        typeMap.set(questionType, typeDatum)

        const difficultyDatum = difficultyMap.get(levelLabel) ?? { label: levelLabel, count: 0 }
        difficultyDatum.count += 1
        difficultyMap.set(levelLabel, difficultyDatum)

        details.push({
          serial,
          questionId: item.questionId,
          questionType,
          difficulty: level,
          difficultyLabel: levelLabel,
          knowledge: question ? [...question.knowledge] : [],
          score: item.score,
          sectionId: section.id,
          sectionTitle: section.title,
          missing
        })
      }
    }
  }

  const avgDifficulty = difficultyCount ? difficultySum / difficultyCount : null
  const typeOrder = new Map(QUESTION_TYPES.map((type, index) => [type, index]))
  const typeDist = Array.from(typeMap.values()).sort((a, b) => {
    const orderA = typeOrder.get(a.type) ?? 999
    const orderB = typeOrder.get(b.type) ?? 999
    return orderA - orderB || a.type.localeCompare(b.type, 'zh-CN')
  })
  const difficultyRank = (label: string): number => {
    const entry = Object.entries(DIFFICULTY_LABELS).find(([, value]) => value === label)
    return entry ? Number(entry[0]) : 999
  }
  const difficultyDist = Array.from(difficultyMap.values()).sort(
    (a, b) => difficultyRank(a.label) - difficultyRank(b.label)
  )

  return {
    count: serial,
    totalScore,
    missingCount,
    avgDifficulty,
    difficultyLabel: composeDifficultyLabel(avgDifficulty),
    typeDist,
    difficultyDist,
    details
  }
}

/* ------------------------------------------------------------------ */
/* 从题库快速组卷                                                      */
/* ------------------------------------------------------------------ */

/** 用一组题目创建组卷草稿：按题型分组，题型顺序遵循题库预设 */
export function composeFromQuestions(questions: QuestionSummary[], title = '未命名组卷'): ComposePaper {
  const paper = createComposePaper({ title })
  const groups = new Map<string, QuestionSummary[]>()
  for (const question of questions) {
    const type = (question.question_type || '其他').trim() || '其他'
    const list = groups.get(type) ?? []
    list.push(question)
    groups.set(type, list)
  }
  const typeOrder = new Map(QUESTION_TYPES.map((type, index) => [type, index]))
  const orderedTypes = Array.from(groups.keys()).sort((a, b) => {
    const orderA = typeOrder.get(a) ?? 999
    const orderB = typeOrder.get(b) ?? 999
    return orderA - orderB || a.localeCompare(b, 'zh-CN')
  })
  for (const type of orderedTypes) {
    const section = createComposeSection(paper.volumes[0].id, `${chineseNumeral(paper.sections.length + 1)}、${type}`)
    paper.sections.push(section)
    for (const question of groups.get(type) ?? []) {
      paper.items.push({
        questionId: question.id,
        sectionId: section.id,
        score: defaultComposeScore(question.question_type)
      })
    }
  }
  ensureComposeStructure(paper)
  return paper
}

/**
 * 复制一份组卷草稿：重新生成草稿、分卷、大题 id，避免两份草稿共用键。
 * 通过 JSON 深拷贝只保留纯数据，适合响应式对象与旧数据。
 */
export function duplicateComposePaper(source: ComposePaper): ComposePaper {
  const clone = JSON.parse(JSON.stringify(source)) as ComposePaper
  const now = nowIso()
  clone.id = composeId('paper')
  clone.title = `${source.title || '未命名组卷'}（副本）`
  clone.createdAt = now
  clone.updatedAt = now
  const volumeIds = new Map<string, string>()
  clone.volumes = (clone.volumes ?? []).map((volume) => {
    const id = composeId('vol')
    volumeIds.set(volume.id, id)
    return { ...volume, id }
  })
  const sectionIds = new Map<string, string>()
  clone.sections = (clone.sections ?? []).map((section) => {
    const id = composeId('sec')
    sectionIds.set(section.id, id)
    return { ...section, id, volumeId: volumeIds.get(section.volumeId) ?? clone.volumes[0]?.id ?? '' }
  })
  clone.items = (clone.items ?? []).map((item) => ({
    ...item,
    sectionId: sectionIds.get(item.sectionId) ?? ''
  }))
  const paper = createComposePaper(clone)
  paper.items = paper.items.filter((item) => paper.sections.some((section) => section.id === item.sectionId))
  return paper
}

/* ------------------------------------------------------------------ */
/* 持久化归一化（settings 表防止旧数据/脏数据导致崩溃）                  */
/* ------------------------------------------------------------------ */

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asNumber(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

const PAGE_SIZES: ComposePageSize[] = ['A4', '16K', 'A4_2COL', 'A3_2COL', 'B4_2COL', '8K_2COL']
const FONT_SIZES: ComposeFontSize[] = ['wuhao', 'xiaosi', 'sihao', 'sanhao']

export function normalizeComposePaper(raw: unknown): ComposePaper | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, any>
  const defaults = defaultComposeOptions()
  const flagsSource = source.flags && typeof source.flags === 'object' ? source.flags : {}
  const flags = defaultComposeFlags()
  for (const key of Object.keys(flags) as (keyof ComposeHeaderFlags)[]) {
    flags[key] = asBoolean(flagsSource[key], flags[key])
  }
  const optionsSource = source.options && typeof source.options === 'object' ? source.options : {}
  const answerFieldsSource =
    optionsSource.answerFields && typeof optionsSource.answerFields === 'object' ? optionsSource.answerFields : {}
  const answerFields = defaultComposeAnswerFields()
  for (const key of Object.keys(answerFields) as (keyof ComposeAnswerFields)[]) {
    answerFields[key] = asBoolean(answerFieldsSource[key], answerFields[key])
  }
  const pageSize = PAGE_SIZES.includes(optionsSource.pageSize)
    ? (optionsSource.pageSize as ComposePageSize)
    : defaults.pageSize
  const fontSize = FONT_SIZES.includes(optionsSource.fontSize)
    ? (optionsSource.fontSize as ComposeFontSize)
    : defaults.fontSize
  const answerPosition: ComposeExportOptions['answerPosition'] = ['none', 'afterQuestion', 'endOfPaper'].includes(
    optionsSource.answerPosition
  )
    ? optionsSource.answerPosition
    : defaults.answerPosition
  const sourcePosition: ComposeExportOptions['sourcePosition'] = ['none', 'beforeContent', 'withAnswer'].includes(
    optionsSource.sourcePosition
  )
    ? optionsSource.sourcePosition
    : defaults.sourcePosition

  const volumes: ComposeVolume[] = (Array.isArray(source.volumes) ? source.volumes : [])
    .filter((volume: unknown) => volume && typeof volume === 'object')
    .map((volume: Record<string, any>) => ({
      id: asString(volume.id) || composeId('vol'),
      title: asString(volume.title),
      note: asString(volume.note)
    }))
  const sections: ComposeSection[] = (Array.isArray(source.sections) ? source.sections : [])
    .filter((section: unknown) => section && typeof section === 'object')
    .map((section: Record<string, any>) => ({
      id: asString(section.id) || composeId('sec'),
      volumeId: asString(section.volumeId),
      title: asString(section.title) || '新大题',
      note: asString(section.note)
    }))
  const items: ComposeItem[] = (Array.isArray(source.items) ? source.items : [])
    .filter((item: unknown) => item && typeof item === 'object')
    .map((item: Record<string, any>) => ({
      questionId: Math.trunc(asNumber(item.questionId, 0)),
      sectionId: asString(item.sectionId),
      score: roundScore(item.score)
    }))
    .filter((item: ComposeItem) => item.questionId > 0)

  const paper = createComposePaper({
    id: asString(source.id) || composeId('paper'),
    title: asString(source.title, '未命名组卷'),
    subtitle: asString(source.subtitle),
    secretMark: asString(source.secretMark, '保密★启用前'),
    examDuration: asString(source.examDuration),
    examRange: asString(source.examRange),
    proposer: asString(source.proposer),
    notice: asString(source.notice),
    flags,
    volumes,
    sections,
    items,
    options: {
      pageSize,
      fontSize,
      answerPosition,
      answerFields,
      sourcePosition,
      fileName: asString(optionsSource.fileName)
    },
    createdAt: asString(source.createdAt) || undefined,
    updatedAt: asString(source.updatedAt) || undefined
  })
  ensureComposeStructure(paper)
  return paper
}

export interface ComposePersistState {
  version: number
  activeId: string
  papers: ComposePaper[]
}

/** 读取 settings 中保存的草稿；无法解析时返回 null */
export function normalizeComposeState(raw: unknown): { activeId: string; papers: ComposePaper[] } | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, any>
  const list = Array.isArray(source.papers) ? source.papers : []
  const papers = list
    .map((entry: unknown) => normalizeComposePaper(entry))
    .filter((entry: ComposePaper | null): entry is ComposePaper => !!entry)
  if (!papers.length) return null
  const activeId = papers.some((paper) => paper.id === source.activeId) ? String(source.activeId) : papers[0].id
  return { activeId, papers }
}
