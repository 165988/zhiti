import { computed, markRaw, reactive } from 'vue'
import { repository, summaryOf } from './services/repository'
import { hasContentDoc } from './utils/contentDoc'
import {
  apiKeyIssue,
  cloneProvider,
  maskApiKey,
  normalizeAiSettings,
  providerIssues,
  readCredentials,
  removeCredential,
  removeProvider,
  resolveSelection,
  sanitizeApiKey,
  setDefaultModel,
  setTemperature,
  upsertProvider,
  writeCredential
} from './ai'
import { disposeAllSources } from './utils/source'
import type { AiCredentialChange, AiProviderConfig, AiRoute, AiSettings } from './ai/types'
import type { AppSettings, KnowledgePoint, Paper, Question, QuestionSummary, Region } from './types'

/** 标记「添加答案」模式是否进行中；仅用于刷新后提示，不保存区域数据 */
export const PENDING_ANSWER_FLAG = 'zhiti.pending-answer'

/** 「添加答案」暂存的答案框（仅内存，跨视图传递；刷新页面才会丢失） */
export interface PendingAnswer {
  /** 会话内唯一 id，用作渲染 key；界面编号按数组顺序实时重排 */
  id: number
  paperId: number
  /** 一个答案可由多个框选区域合并而成，识别时按页码与位置拼接 */
  regions: Region[]
  createdAt: string
}

/** 题库页的筛选/排序/分页状态：切换到别的页面再回来时原样恢复 */
export interface BankViewState {
  keyword: string
  subject: string
  grade: string
  year: string
  type: string
  difficulty: string
  knowledge: string
  paper: string
  sortBy: 'order' | 'new' | 'difficulty'
  pageIndex: number
}

export function createBankViewState(): BankViewState {
  return {
    keyword: '',
    subject: '',
    grade: '',
    year: '',
    type: '',
    difficulty: '',
    knowledge: '',
    paper: '',
    sortBy: 'order',
    pageIndex: 1
  }
}

export interface UiState {
  activePaperId: number | null
  activeQuestionId: number | null
  /** 从其他视图跳入题库后，需要自动打开的题目文档 id */
  pendingPaperId: number | null
  exportIds: number[]
  /** 题库「选择题目」模式：开启后点击卡片即加入/移出导出选择 */
  selectMode: boolean
  /** 导出设置弹窗开关（导出不再是独立路由页面） */
  exportOpen: boolean
  bankKeyword: string
  /** 题库页筛选/排序/分页，跨视图切换后保留 */
  bankView: BankViewState
  /** 每份试卷最后浏览的页码，切换视图/试卷后恢复 */
  cutPageByPaper: Record<number, number>
  /** 用户已进入切题页：之后从其它页面点回「试卷库」时直接回到切题页 */
  cutViewActive: boolean
  /** 切割页暂存的答案区域，用于跳转题库选择目标题目 */
  pendingAnswers: PendingAnswer[]
  activePendingAnswerId: number | null
  /** 全局命令面板与快捷键说明 */
  paletteOpen: boolean
  helpOpen: boolean
  /** 设置弹窗开关（设置不再是独立路由页面） */
  settingsOpen: boolean
  /** 打开设置弹窗时默认展示的分区 */
  settingsSection: 'models' | 'data' | 'mcp' | 'about'
}

const defaultSettings: AppSettings = { ai: normalizeAiSettings(undefined) }

const DETAIL_LIMIT = 8

/** API 密钥的保存位置：系统凭据管理器 / 明文降级 / 未设置 */
export type KeyStorage = 'unknown' | 'keyring' | 'plain' | 'none'

export const security = reactive({ keyStorage: 'unknown' as KeyStorage })

/** 已加载的凭据（引用 → 明文），只存在于内存；界面只能通过掩码函数读取。 */
const aiCredentials = reactive<Record<string, string>>({})

export const state = reactive({
  ready: false,
  papers: [] as Paper[],
  questions: [] as QuestionSummary[],
  knowledge: [] as KnowledgePoint[],
  settings: structuredClone(defaultSettings) as AppSettings,
  /** 完整题目（含图片与题目文档）按需加载后的缓存 */
  details: new Map<number, Question>(),
  /** 详情缓存版本号，供界面在后台更新后同步 */
  detailVersion: 0
})

export const ui = reactive<UiState>({
  activePaperId: null,
  activeQuestionId: null,
  pendingPaperId: null,
  exportIds: [],
  selectMode: false,
  exportOpen: false,
  bankKeyword: '',
  bankView: createBankViewState(),
  cutPageByPaper: {},
  cutViewActive: false,
  pendingAnswers: [],
  activePendingAnswerId: null,
  paletteOpen: false,
  helpOpen: false,
  settingsOpen: false,
  settingsSection: 'models'
})

let pendingAnswerSeq = 0
const detailOrder: number[] = []
const detailLoading = new Map<number, Promise<Question | undefined>>()

function touchDetail(id: number): void {
  const index = detailOrder.indexOf(id)
  if (index >= 0) detailOrder.splice(index, 1)
  detailOrder.push(id)
  while (detailOrder.length > DETAIL_LIMIT) {
    const oldest = detailOrder.shift()
    if (oldest !== undefined) state.details.delete(oldest)
  }
}

function cacheDetail(question: Question): void {
  // 缓存是不可变快照：markRaw 避免大文档与 base64 图片被深层响应式代理
  state.details.set(question.id, markRaw(question))
  touchDetail(question.id)
  state.detailVersion += 1
}

export function peekQuestion(id: number): Question | undefined {
  return state.details.get(id)
}

/** 按需加载完整题目；同一题并发请求会复用同一个 Promise */
export async function ensureQuestion(id: number): Promise<Question | undefined> {
  const cached = state.details.get(id)
  if (cached) {
    touchDetail(id)
    return cached
  }
  const pending = detailLoading.get(id)
  if (pending) return pending
  const task = repository
    .question(id)
    .then((question) => {
      if (!question) return undefined
      cacheDetail(question)
      return question
    })
    .finally(() => detailLoading.delete(id))
  detailLoading.set(id, task)
  return task
}

function updateSummary(question: Question): void {
  const summary = summaryOf(question)
  const index = state.questions.findIndex((item) => item.id === question.id)
  if (index >= 0) state.questions[index] = summary
  else state.questions.push(summary)
}

/** 「一键识别」批量任务状态：放在 store 中，切换视图后任务与进度仍然保留 */
export interface BatchLayoutState {
  running: boolean
  stopping: boolean
  current: string
  done: number
  total: number
  failed: string[]
  /** 每次启动/重置自增，用于丢弃旧任务迟到的结果 */
  runId: number
}

export const batchLayout = reactive<BatchLayoutState>({
  running: false,
  stopping: false,
  current: '',
  done: 0,
  total: 0,
  failed: [],
  runId: 0
})

/** 正在 AI 识别题目文档的题目 id：题库卡片据此显示「识别中」转圈 */
export const recognizingIds = reactive(new Set<number>())

/** 启动一次批量任务并返回本次运行令牌 */
export function beginBatchLayout(total: number): number {
  batchLayout.runId += 1
  batchLayout.running = true
  batchLayout.stopping = false
  batchLayout.current = ''
  batchLayout.done = 0
  batchLayout.total = total
  batchLayout.failed = []
  return batchLayout.runId
}

export function resetBatchLayout(): void {
  batchLayout.runId += 1
  batchLayout.running = false
  batchLayout.stopping = false
  batchLayout.current = ''
  batchLayout.done = 0
  batchLayout.total = 0
  batchLayout.failed = []
}

/** 新增一个待处理答案框，并设为当前操作项 */
export function addPendingAnswer(paperId: number, regions: Region[]): PendingAnswer {
  pendingAnswerSeq += 1
  const item: PendingAnswer = {
    id: pendingAnswerSeq,
    paperId,
    regions: regions.map((region) => ({ ...region })),
    createdAt: new Date().toISOString()
  }
  ui.pendingAnswers = [...ui.pendingAnswers, item]
  ui.activePendingAnswerId = item.id
  sessionStorage.setItem(PENDING_ANSWER_FLAG, '1')
  return item
}

/** 移除一个待处理答案框；还剩其它框时自动选中相邻的一个 */
export function removePendingAnswer(id: number): void {
  const index = ui.pendingAnswers.findIndex((item) => item.id === id)
  if (index === -1) return
  const rest = ui.pendingAnswers.filter((item) => item.id !== id)
  ui.pendingAnswers = rest
  if (ui.activePendingAnswerId === id) {
    ui.activePendingAnswerId = rest[Math.min(index, rest.length - 1)]?.id ?? null
  }
  if (!rest.length) {
    ui.activePendingAnswerId = null
    sessionStorage.removeItem(PENDING_ANSWER_FLAG)
  }
}

/** 旧版本首次启动时写入的预置知识点目录；现在仅用于一次性清理，不再产生新数据 */
const LEGACY_SEED_KNOWLEDGE: Record<string, string[]> = {
  物理: [
    '运动的描述',
    '匀变速直线运动',
    '相互作用与力',
    '牛顿运动定律',
    '曲线运动',
    '万有引力',
    '机械能守恒',
    '静电场',
    '恒定电流',
    '磁场',
    '电磁感应',
    '交变电流',
    '光的折射与反射',
    '机械振动与机械波',
    '动量守恒',
    '热学基础'
  ],
  数学: [
    '集合与常用逻辑用语',
    '函数与导数',
    '三角函数',
    '平面向量',
    '数列',
    '不等式',
    '立体几何',
    '解析几何',
    '概率与统计',
    '复数',
    '排列组合',
    '算法初步'
  ],
  化学: [
    '物质的分类与转化',
    '化学计量',
    '离子反应',
    '氧化还原反应',
    '金属及其化合物',
    '非金属及其化合物',
    '化学反应速率与平衡',
    '水溶液中的离子平衡',
    '电化学',
    '有机化合物',
    '化学实验基础'
  ],
  英语: ['语法填空', '完形填空', '阅读理解', '七选五', '书面表达', '听力理解', '词汇与短语', '定语从句', '时态与语态'],
  语文: ['现代文阅读', '文言文阅读', '古诗词鉴赏', '语言文字运用', '名篇名句默写', '作文', '文学类文本', '实用类文本'],
  生物: [
    '细胞的分子组成',
    '细胞的结构与功能',
    '细胞的代谢',
    '细胞的生命历程',
    '遗传的基本规律',
    '基因的表达',
    '变异与育种',
    '生命活动的调节',
    '生态系统',
    '生物技术实践'
  ],
  历史: [
    '古代中国政治制度',
    '近代中国民主革命',
    '现代中国外交',
    '古代世界经济',
    '近代世界经济',
    '世界现代史',
    '史学素养'
  ],
  地理: [
    '地球与地图',
    '大气运动',
    '水循环与洋流',
    '地貌形成',
    '人口与城市',
    '农业与工业区位',
    '区域可持续发展',
    '地理信息技术'
  ],
  政治: ['经济生活', '政治生活', '文化生活', '生活与哲学', '当代国际政治与经济']
}

const PRESET_CLEANUP_KEY = 'knowledge-preset-cleanup-v1'

/** 一次性清除旧版本写入、且从未被题目引用的预置知识点 */
async function cleanupLegacyPresetKnowledge(): Promise<void> {
  const done = await repository.getSetting<boolean>(PRESET_CLEANUP_KEY)
  if (done) return
  const presetNames = new Set(Object.values(LEGACY_SEED_KNOWLEDGE).flat())
  const usedNames = new Set(state.questions.flatMap((question) => question.knowledge))
  const removable = state.knowledge.filter((point) => presetNames.has(point.name) && !usedNames.has(point.name))
  for (const row of removable) await repository.removeKnowledge(row.id)
  const removedIds = new Set(removable.map((row) => row.id))
  state.knowledge = state.knowledge.filter((row) => !removedIds.has(row.id))
  await repository.setSetting(PRESET_CLEANUP_KEY, true)
}

/** 读取某个服务商的明文密钥（只在内存里；未加载或未配置时为空串）。 */
export function aiKeyFor(providerId: string): string {
  const provider = state.settings.ai.providers[providerId]
  if (!provider) return ''
  return sanitizeApiKey(aiCredentials[provider.credentialRef] ?? provider.plainKey ?? '')
}

/** 已保存密钥的掩码预览：界面只能拿到掩码，拿不到明文。 */
export function aiCredentialMask(providerId: string): string | null {
  const value = aiKeyFor(providerId)
  return value ? maskApiKey(value) : null
}

/**
 * 解析当前默认模型对应的请求路由；未选择模型或没有密钥时返回 null。
 *
 * 界面先用它做统一的前置判断，再把路由交给 chat()/任务函数：
 * 请求层不再从设置里自己找 baseUrl/model/apiKey。
 */
export function aiRoute(): AiRoute | null {
  const resolved = resolveSelection(state.settings.ai)
  if (!resolved) return null
  const apiKey = aiKeyFor(resolved.provider.id)
  if (!apiKey) return null
  return {
    provider: resolved.provider.id,
    displayName: resolved.provider.displayName,
    api: resolved.provider.api,
    baseURL: resolved.provider.baseURL,
    model: resolved.model.id,
    input: [...resolved.model.input],
    ...(resolved.model.maxTokens === undefined ? {} : { maxTokens: resolved.model.maxTokens }),
    apiKey,
    temperature: state.settings.ai.temperature
  }
}

/** 当前模型的展示文案，供顶栏选择器使用。 */
export function aiModelLabel(): string {
  const resolved = resolveSelection(state.settings.ai)
  return resolved ? resolved.model.name || resolved.model.id : '选择模型'
}

async function persistAiSettings(next: AiSettings): Promise<void> {
  state.settings.ai = next
  await repository.saveSettings(state.settings)
}

/** 写入一个服务商的密钥：凭据管理器优先，不可用时保留明文兜底。 */
async function storeProviderCredential(provider: AiProviderConfig, raw: string): Promise<void> {
  const key = sanitizeApiKey(raw)
  if (!key) {
    await clearProviderCredential(provider)
    return
  }
  const issue = apiKeyIssue(key)
  if (issue) throw new Error(issue)
  try {
    await writeCredential(provider.credentialRef, key)
    aiCredentials[provider.credentialRef] = key
    security.keyStorage = 'keyring'
    delete provider.plainKey
  } catch {
    // 凭据管理器不可用时保留 plainKey 兜底，保证 AI 功能不中断
    provider.plainKey = key
    aiCredentials[provider.credentialRef] = key
    security.keyStorage = 'plain'
  }
}

/** 删除一个服务商的密钥；幂等。 */
async function clearProviderCredential(provider: AiProviderConfig): Promise<void> {
  delete aiCredentials[provider.credentialRef]
  delete provider.plainKey
  try {
    await removeCredential(provider.credentialRef)
    if (!Object.keys(aiCredentials).length) security.keyStorage = 'none'
  } catch {
    security.keyStorage = 'plain'
  }
}

/**
 * 启动时读取凭据：
 * 1. 读取全部引用凭据到内存，供 aiRoute() 同步解析；
 * 2. 用设置里的 `plainKey` 兜底（凭据管理器不可用时仍能用）。
 *
 * 旧版密钥（单个密钥字符串、按服务商名平铺的 map、设置里的明文 apiKey）
 * 一律不迁移，用户重新填写即可。
 */
async function hydrateAiCredentials(): Promise<void> {
  const providers = Object.values(state.settings.ai.providers)
  let plainFallback = false
  try {
    Object.assign(aiCredentials, await readCredentials())
  } catch {
    plainFallback = true
  }
  // 凭据管理器不可用时，用设置里的明文兜底保证本机仍能用
  for (const provider of providers) {
    const fallback = sanitizeApiKey(provider.plainKey ?? '')
    if (fallback) aiCredentials[provider.credentialRef] = fallback
  }
  if (plainFallback) security.keyStorage = 'plain'
  else security.keyStorage = Object.keys(aiCredentials).length ? 'keyring' : 'none'
}

/** 旧版设置里可能残留的明文密钥字段名（归一化时已丢弃，只用于覆盖写入一次）。 */
function hasLegacyKeyMaterial(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false
  const ai = (raw as Record<string, unknown>).ai
  if (!ai || typeof ai !== 'object') return false
  const entry = ai as Record<string, unknown>
  if (typeof entry.apiKey === 'string' && entry.apiKey) return true
  const profiles = entry.profiles
  if (!profiles || typeof profiles !== 'object') return false
  for (const value of Object.values(profiles as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const profile = value as Record<string, unknown>
    if (typeof profile.apiKey === 'string' && profile.apiKey) return true
    if (typeof profile.plainKey === 'string' && profile.plainKey) return true
  }
  return false
}

export async function initStore(): Promise<void> {
  if (state.ready) return
  const [papers, questions, knowledge, settings] = await Promise.all([
    repository.papers(),
    repository.questions(),
    repository.knowledge(),
    repository.settings()
  ])
  state.papers = papers.sort((a, b) => b.created_at.localeCompare(a.created_at))
  state.questions = questions.sort((a, b) => a.order - b.order)
  state.knowledge = knowledge.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  state.settings = { ai: normalizeAiSettings(settings?.ai) }

  await hydrateAiCredentials()
  // 旧版明文密钥不迁移：归一化后已从内存状态里丢弃，这里把旧字段从设置行覆盖掉
  if (hasLegacyKeyMaterial(settings)) await repository.saveSettings(state.settings)
  await cleanupLegacyPresetKnowledge()
  state.ready = true
}

/**
 * 外部写入（如 MCP 工具）后轻量刷新：只重读列表并清掉详情缓存，
 * 不重置界面状态，避免打断用户正在进行的操作。
 */
export async function refreshStore(): Promise<void> {
  const [papers, questions, knowledge] = await Promise.all([
    repository.papers(),
    repository.questions(),
    repository.knowledge()
  ])
  state.papers = papers.sort((a, b) => b.created_at.localeCompare(a.created_at))
  state.questions = questions.sort((a, b) => a.order - b.order)
  state.knowledge = knowledge.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  state.details.clear()
  detailOrder.length = 0
  state.detailVersion += 1
  if (ui.activePaperId && !state.papers.some((paper) => paper.id === ui.activePaperId)) {
    ui.activePaperId = state.papers[0]?.id ?? null
  }
  if (ui.activeQuestionId && !state.questions.some((question) => question.id === ui.activeQuestionId)) {
    ui.activeQuestionId = null
  }
}

export async function reloadStore(): Promise<void> {
  resetBatchLayout()
  state.ready = false
  state.papers = []
  state.questions = []
  state.knowledge = []
  state.details.clear()
  detailOrder.length = 0
  state.detailVersion += 1
  ui.activePaperId = null
  ui.activeQuestionId = null
  ui.pendingPaperId = null
  ui.exportIds = []
  ui.bankKeyword = ''
  ui.bankView = createBankViewState()
  ui.cutPageByPaper = {}
  ui.cutViewActive = false
  ui.pendingAnswers = []
  ui.activePendingAnswerId = null
  sessionStorage.removeItem(PENDING_ANSWER_FLAG)
  for (const ref of Object.keys(aiCredentials)) delete aiCredentials[ref]
  security.keyStorage = 'unknown'
  await disposeAllSources()
  await initStore()
}

/**
 * 保存一个服务商（新增或编辑）及其凭据变更。
 *
 * 密钥语义与 DSH 一致：`keep` 保留已存密钥，`set` 整项替换，`remove` 删除；
 * 明文只在传参的这一刻存在，随后写入凭据管理器并从草稿中清掉。
 */
export async function saveAiProvider(draft: AiProviderConfig, change: AiCredentialChange): Promise<void> {
  const provider = cloneProvider(draft)
  const existing = state.settings.ai.providers[provider.id]
  delete provider.plainKey
  // 草稿不携带明文；沿用设置里已有的兜底，由本次凭据变更决定去留
  if (change.kind === 'keep' && existing?.plainKey) provider.plainKey = existing.plainKey

  const issues = providerIssues(provider)
  if (issues.length) throw new Error(issues[0])

  if (change.kind === 'set') await storeProviderCredential(provider, change.value)
  if (change.kind === 'remove') await clearProviderCredential(provider)

  await persistAiSettings(upsertProvider(state.settings.ai, provider))
}

/** 删除一个服务商；默认模型指向它时自动退回第一个可用模型。 */
export async function removeAiProvider(id: string): Promise<void> {
  const provider = state.settings.ai.providers[id]
  if (provider) await clearProviderCredential(provider)
  await persistAiSettings(removeProvider(state.settings.ai, id))
}

/** 设置默认模型（新任务使用）。 */
export async function selectAiModel(selection: { provider: string; model: string }): Promise<void> {
  await persistAiSettings(setDefaultModel(state.settings.ai, selection))
}

/** 保存温度；越界值收敛到 0~1。 */
export async function saveAiTemperature(value: number): Promise<void> {
  await persistAiSettings(setTemperature(state.settings.ai, value))
}

export async function createPaper(input: {
  title: string
  year: number
  subject: string
  grade: string
  page_count: number
  source_name?: string
  source_type?: Paper['source_type']
  file: ArrayBuffer
}): Promise<Paper> {
  const paper: Paper = {
    id: 0,
    title: input.title,
    year: input.year,
    subject: input.subject,
    grade: input.grade,
    created_at: new Date().toISOString(),
    page_count: input.page_count,
    source_name: input.source_name,
    source_type: input.source_type
  }
  const id = await repository.savePaper(paper)
  paper.id = id
  await repository.saveSource(id, input.file)
  state.papers.unshift(paper)
  return paper
}

export async function updatePaper(
  id: number,
  patch: Partial<Pick<Paper, 'title' | 'year' | 'subject' | 'grade'>>
): Promise<void> {
  const index = state.papers.findIndex((paper) => paper.id === id)
  if (index < 0) return
  const next: Paper = { ...state.papers[index], ...patch, id }
  state.papers[index] = next
  await repository.savePaper(next)
}

export async function deletePaper(paperId: number): Promise<void> {
  const related = state.questions.filter((question) => question.paper_id === paperId)
  for (const question of related) {
    state.details.delete(question.id)
    const index = detailOrder.indexOf(question.id)
    if (index >= 0) detailOrder.splice(index, 1)
  }
  state.questions = state.questions.filter((question) => question.paper_id !== paperId)
  await repository.removePaper(paperId)
  state.papers = state.papers.filter((paper) => paper.id !== paperId)
  delete ui.cutPageByPaper[paperId]
  if (ui.activePaperId === paperId) ui.activePaperId = state.papers[0]?.id ?? null
  state.detailVersion += 1
}

function toPlainRegion(region: Question['regions'][number]): Question['regions'][number] {
  return { page: region.page, x: region.x, y: region.y, w: region.w, h: region.h }
}

/** 结构化内容是 Vue 响应式代理，写入数据库前转成纯 JSON */
function toPlainContent(content: Question['content']): Question['content'] {
  return content ? (JSON.parse(JSON.stringify(content)) as NonNullable<Question['content']>) : undefined
}

function toPlainAnswerBlocks(blocks: Question['answerBlocks']): Question['answerBlocks'] {
  return blocks?.length ? (JSON.parse(JSON.stringify(blocks)) as NonNullable<Question['answerBlocks']>) : undefined
}

function nextOrder(): number {
  return state.questions.reduce((max, question) => Math.max(max, question.order), 0) + 1
}

export async function createQuestion(input: Partial<Question>): Promise<Question> {
  const content = toPlainContent(input.content)
  const question: Question = {
    id: 0,
    paper_id: input.paper_id ?? null,
    image_key: input.image_key ?? null,
    answer_image_key: input.answer_image_key ?? null,
    image: input.image ?? '',
    regions: (input.regions ?? []).map(toPlainRegion),
    text: input.text ?? '',
    answer: input.answer ?? '',
    answerImage: input.answerImage,
    answerBlocks: toPlainAnswerBlocks(input.answerBlocks),
    difficulty: input.difficulty ?? 1,
    question_type: input.question_type ?? '其他',
    created_at: input.created_at ?? new Date().toISOString(),
    order: input.order && input.order > 0 ? input.order : nextOrder(),
    knowledge: [...(input.knowledge ?? [])],
    analysis: input.analysis ?? '',
    has_content: hasContentDoc(content),
    content
  }
  const saved = await repository.saveQuestion(question)
  question.id = saved.id
  question.image_key = saved.image_key
  question.answer_image_key = saved.answer_image_key
  cacheDetail(question)
  updateSummary(question)
  return question
}

export async function updateQuestion(id: number, patch: Partial<Question>): Promise<void> {
  const current = state.details.get(id) ?? (await ensureQuestion(id))
  if (!current) return
  const next: Question = {
    ...current,
    ...patch,
    id,
    regions: patch.regions ? patch.regions.map(toPlainRegion) : current.regions.map(toPlainRegion),
    knowledge: [...(patch.knowledge ?? current.knowledge)],
    content: patch.content !== undefined ? toPlainContent(patch.content) : current.content,
    answerBlocks: patch.answerBlocks !== undefined ? toPlainAnswerBlocks(patch.answerBlocks) : current.answerBlocks
  }
  next.has_content = hasContentDoc(next.content)
  const saved = await repository.saveQuestion(next)
  next.image_key = saved.image_key
  next.answer_image_key = saved.answer_image_key
  cacheDetail(next)
  updateSummary(next)
}

export async function deleteQuestion(id: number): Promise<void> {
  state.questions = state.questions.filter((question) => question.id !== id)
  state.details.delete(id)
  const index = detailOrder.indexOf(id)
  if (index >= 0) detailOrder.splice(index, 1)
  state.detailVersion += 1
  await repository.removeQuestion(id)
  if (ui.activeQuestionId === id) ui.activeQuestionId = null
  ui.exportIds = ui.exportIds.filter((value) => value !== id)
}

export async function addKnowledgePoint(name: string, subject: string): Promise<KnowledgePoint> {
  const existing = state.knowledge.find((point) => point.name === name && point.subject === subject)
  if (existing) return existing
  const row: KnowledgePoint = { id: 0, name, parent_id: null, subject }
  const id = await repository.saveKnowledge(row)
  row.id = id
  state.knowledge.push(row)
  state.knowledge.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  return row
}

/** 试卷 id 索引：列表渲染/搜索逐题查试卷时避免 O(N) 线性扫描 */
const paperById = computed(() => new Map(state.papers.map((paper) => [paper.id, paper])))

export function paperOf(question: Pick<QuestionSummary, 'paper_id'>): Paper | undefined {
  return question.paper_id == null ? undefined : paperById.value.get(question.paper_id)
}

/** 题目 id 索引 */
export const questionById = computed(() => new Map(state.questions.map((question) => [question.id, question])))

/** 题目在所属试卷内的序号（从 1 开始），与 state.questions 的排列顺序一致 */
const questionIndexById = computed(() => {
  const counters = new Map<number | null, number>()
  const indexes = new Map<number, number>()
  for (const question of state.questions) {
    const next = (counters.get(question.paper_id) ?? 0) + 1
    counters.set(question.paper_id, next)
    indexes.set(question.id, next)
  }
  return indexes
})

export function questionIndexInPaper(question: Pick<QuestionSummary, 'id' | 'paper_id'>): number {
  return questionIndexById.value.get(question.id) ?? 0
}

/** 每份试卷的题目数量 */
export const questionCountByPaper = computed(() => {
  const counts = new Map<number | null, number>()
  for (const question of state.questions) {
    counts.set(question.paper_id, (counts.get(question.paper_id) ?? 0) + 1)
  }
  return counts
})
