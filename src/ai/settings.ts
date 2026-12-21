import { catalogProvider, cloneModels } from './catalog'
import { baseUrlIssue, modelInputFromId } from './endpoint'
import type { AiModel, AiModelSelection, AiProviderConfig, AiSettings } from './types'
import { credentialRefFor } from './credential-ref'

/**
 * AI 设置的纯函数层：归一化（含旧版结构迁移）、校验、增删改与模型选择。
 *
 * 这里不做任何 I/O：设置页的草稿、持久化与凭据读写在 store 层完成，
 * 因此迁移和校验都可以直接单元测试。
 *
 * 全新安装不预置任何服务商与模型：内置目录只提供端点与协议，模型目录由
 * 「获取可用模型」或手动添加填充；旧版明文密钥不做迁移，需要用户重新填写。
 */

export const DEFAULT_TEMPERATURE = 0.2

/** Provider ID 语法：小写字母开头，只允许小写字母、数字、连字符与下划线。 */
export const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/

/** 旧版服务商的展示名；目录里没有的（例如 custom）沿用这些名字。 */
const LEGACY_DISPLAY_NAMES: Record<string, string> = {
  deepseek: 'DeepSeek',
  qwen: '通义千问',
  custom: '自定义模型 API'
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function clampTemperature(value: unknown, fallback = DEFAULT_TEMPERATURE): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(1, Math.max(0, parsed))
}

/** 归一化一个模型条目；缺 id 的条目返回 null（坏数据直接丢弃）。 */
function normalizeModel(raw: unknown, fallbackId?: string): AiModel | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = text(item.id) || (fallbackId ?? '')
  if (!id) return null
  const declared = Array.isArray(item.input)
    ? item.input.filter((value): value is 'text' | 'image' => value === 'text' || value === 'image')
    : []
  const input = declared.length ? Array.from(new Set(declared)) : modelInputFromId(id)
  const contextWindow = positiveInteger(item.contextWindow)
  const maxTokens = positiveInteger(item.maxTokens)
  return {
    id,
    name: text(item.name) || id,
    input,
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens })
  }
}

/** 归一化一个服务商条目；没有模型或地址为空时返回 null。 */
function normalizeProvider(id: string, raw: unknown): AiProviderConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const baseURL = text(item.baseURL) || text(item.baseUrl)
  const models: AiModel[] = []
  if (Array.isArray(item.models)) {
    for (const entry of item.models) {
      const model = normalizeModel(entry)
      if (model && !models.some((existing) => existing.id === model.id)) models.push(model)
    }
  }
  // 兼容更早的「一个服务商一个模型」写法
  const singleModel = text(item.model)
  if (singleModel && !models.some((model) => model.id === singleModel)) {
    models.push({ id: singleModel, name: singleModel, input: modelInputFromId(singleModel) })
  }
  if (!models.length) return null
  // 目前只有 OpenAI 兼容协议；未知值按它处理，避免旧数据被丢弃
  const protocol: AiProviderConfig['api'] = 'openai-completions'
  const plainKey = text(item.plainKey)
  return {
    id,
    displayName: text(item.displayName) || LEGACY_DISPLAY_NAMES[id] || id,
    api: protocol,
    baseURL,
    credentialRef: text(item.credentialRef) || credentialRefFor(id),
    models,
    ...(plainKey ? { plainKey } : {})
  }
}

/** 按目录条目创建一份可编辑的服务商配置；模型目录初始为空，由接口或用户填入。 */
export function providerFromCatalog(id: string): AiProviderConfig {
  const entry = catalogProvider(id)
  if (!entry) throw new Error(`未知的内置服务商：${id}`)
  return {
    id: entry.id,
    displayName: entry.displayName,
    api: entry.api,
    baseURL: entry.baseURL,
    credentialRef: credentialRefFor(entry.id),
    models: []
  }
}

/** 深拷贝服务商草稿，避免界面编辑污染 state / 目录常量。 */
export function cloneProvider(provider: AiProviderConfig): AiProviderConfig {
  return { ...provider, models: cloneModels(provider.models) }
}

/** 全新安装的默认设置：没有任何服务商与模型，等待用户自行添加。 */
export function defaultAiSettings(): AiSettings {
  return { providers: {}, defaultModel: null, temperature: DEFAULT_TEMPERATURE }
}

/** 旧版单服务商配置（当前版本之前的存储结构）。 */
interface LegacySettings {
  provider?: unknown
  profiles?: unknown
  baseUrl?: unknown
  baseURL?: unknown
  model?: unknown
  visionModel?: unknown
  temperature?: unknown
}

/**
 * 把旧版的单个 profile 转成服务商条目；地址与模型都为空时返回 null。
 *
 * 只保留端点与模型 id：旧目录的模型清单与明文密钥都不再迁移，
 * 迁移后用户可点「获取可用模型」按账号实际能力重建模型目录。
 */
function legacyProvider(id: string, raw: unknown, fallbackModel = ''): AiProviderConfig | null {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const baseURL = text(item.baseUrl) || text(item.baseURL)
  const model = text(item.model) || fallbackModel
  if (!baseURL && !model) return null
  const entry = catalogProvider(id)
  const models: AiModel[] = model ? [{ id: model, name: model, input: modelInputFromId(model) }] : []
  if (!models.length) return null
  return {
    id,
    displayName: entry?.displayName ?? LEGACY_DISPLAY_NAMES[id] ?? id,
    api: 'openai-completions',
    baseURL: baseURL || entry?.baseURL || '',
    credentialRef: credentialRefFor(id),
    models
  }
}

/** 迁移旧版（含再上一版单配置）设置；无法识别的输入回退默认值。 */
function normalizeLegacy(saved: LegacySettings): AiSettings {
  const active = text(saved.provider) || 'deepseek'
  const legacyModel = text(saved.visionModel) || text(saved.model)
  const legacyBaseURL = text(saved.baseURL) || text(saved.baseUrl)

  const providers: Record<string, AiProviderConfig> = {}
  const savedProfiles = saved.profiles
  if (savedProfiles && typeof savedProfiles === 'object') {
    for (const [id, raw] of Object.entries(savedProfiles as Record<string, unknown>)) {
      const provider = legacyProvider(id, raw)
      if (provider) providers[id] = provider
    }
  }

  // 旧版顶层单配置归属当时选中的服务商
  if (legacyBaseURL || legacyModel) {
    const base = providers[active] ?? legacyProvider(active, {}, legacyModel)
    if (base) {
      base.baseURL = legacyBaseURL || base.baseURL
      if (legacyModel && !base.models.some((model) => model.id === legacyModel)) {
        base.models.push({ id: legacyModel, name: legacyModel, input: modelInputFromId(legacyModel) })
      }
      providers[active] = base
    }
  }

  const order = Object.keys(providers)
  // 选中服务商的旧模型优先于迁移后补入的模型：用户此前明确选的模型不该被改掉
  const activeProfile =
    savedProfiles && typeof savedProfiles === 'object'
      ? ((savedProfiles as Record<string, unknown>)[active] as Record<string, unknown> | undefined)
      : undefined
  const activeProfileModel = text(activeProfile?.model)
  const preferredModel = legacyModel || activeProfileModel
  const selectionModel = preferredModel || providers[active]?.models[0]?.id || ''
  return finalize({
    providers,
    defaultModel: order.length ? { provider: providers[active] ? active : order[0], model: selectionModel } : null,
    temperature: clampTemperature(saved.temperature)
  })
}

/** 归一化新版设置：丢坏数据、补默认值、修正失效的默认模型。 */
function normalizeCurrent(saved: Record<string, unknown>): AiSettings {
  const providers: Record<string, AiProviderConfig> = {}
  const rawProviders = saved.providers
  if (rawProviders && typeof rawProviders === 'object' && !Array.isArray(rawProviders)) {
    for (const [id, raw] of Object.entries(rawProviders as Record<string, unknown>)) {
      const provider = normalizeProvider(id, raw)
      if (provider) providers[id] = provider
    }
  }
  const selection = saved.defaultModel as Partial<AiModelSelection> | undefined
  const selected =
    selection && typeof selection === 'object' && text(selection.provider) && text(selection.model)
      ? { provider: text(selection.provider), model: text(selection.model) }
      : null
  return finalize({ providers, defaultModel: selected, temperature: clampTemperature(saved.temperature) })
}

/**
 * 读取并归一化 AI 设置。
 *
 * 依次识别三种存储形态：新版 `providers` 字典、旧版的 `profiles` 字典、
 * 更早的单配置（`baseUrl` / `model` / `visionModel`）。
 * 旧版明文密钥不做迁移：归一化时直接丢弃，用户需要重新填写。
 */
export function normalizeAiSettings(saved: unknown): AiSettings {
  if (!saved || typeof saved !== 'object') return defaultAiSettings()
  const obj = saved as Record<string, unknown>
  const current =
    obj.providers && typeof obj.providers === 'object' && !Array.isArray(obj.providers)
      ? normalizeCurrent(obj)
      : normalizeLegacy(obj as LegacySettings)
  const hasProvider = Object.keys(current.providers).length > 0
  if (!hasProvider) {
    // 没有可用服务商时保持空目录，但仍尊重用户此前的温度设置
    const fallback = defaultAiSettings()
    return { ...fallback, temperature: clampTemperature(obj.temperature, fallback.temperature) }
  }
  return current
}

/** 保证默认模型可用：失效时退回第一个服务商的第一个模型。 */
function finalize(settings: AiSettings): AiSettings {
  return ensureSelection({ ...settings, providers: { ...settings.providers } })
}

/** 默认模型是否仍然指向存在的服务商与模型。 */
export function selectionExists(settings: AiSettings, selection: AiModelSelection | null): boolean {
  if (!selection) return false
  const provider = settings.providers[selection.provider]
  return !!provider && provider.models.some((model) => model.id === selection.model)
}

/** 修正失效的默认模型；没有任何服务商时置为 null。 */
export function ensureSelection(settings: AiSettings): AiSettings {
  if (selectionExists(settings, settings.defaultModel)) return settings
  const provider = Object.values(settings.providers)[0]
  const model = provider?.models[0]
  return {
    ...settings,
    defaultModel: provider && model ? { provider: provider.id, model: model.id } : null
  }
}

/** 解析默认模型；设置不可用时返回 null（界面据此提示「请先配置模型」）。 */
export function resolveSelection(settings: AiSettings): { provider: AiProviderConfig; model: AiModel } | null {
  const selection = settings.defaultModel
  if (!selection) return null
  const provider = settings.providers[selection.provider]
  const model = provider?.models.find((item) => item.id === selection.model)
  return provider && model ? { provider, model } : null
}

/** 模型是否声明支持图片输入。 */
export function modelSupportsVision(model: AiModel): boolean {
  return model.input.includes('image')
}

/** 非对话模型（向量/重排/语音/绘图等）不参与自动选择。 */
const NON_CHAT_MODEL = /embed|rerank|whisper|tts|speech|audio|moderation|wanx|flux|stable-diffusion|image/i

/** 从候选里自动挑一个：排除非对话模型 → 优先识图模型 → 其余第一个。 */
export function pickAutoModel(models: readonly AiModel[]): AiModel | null {
  if (!models.length) return null
  const chatModels = models.filter((model) => !NON_CHAT_MODEL.test(model.id))
  const pool = chatModels.length ? chatModels : models
  return pool.find(modelSupportsVision) ?? pool[0]
}

/** 校验一个服务商草稿；返回中文问题列表，空数组表示可保存。 */
export function providerIssues(provider: AiProviderConfig): string[] {
  const issues: string[] = []
  if (!PROVIDER_ID_PATTERN.test(provider.id)) {
    issues.push('服务商代号需以小写字母开头，仅含小写字母、数字、- 和 _。')
  }
  if (!provider.displayName.trim()) issues.push('请填写显示名称。')
  const urlIssue = baseUrlIssue(provider.baseURL)
  if (urlIssue) issues.push(urlIssue)
  if (!provider.models.length) issues.push('至少添加一个模型。')
  const ids = new Set<string>()
  for (const [index, model] of provider.models.entries()) {
    const order = index + 1
    if (!model.id.trim()) issues.push(`模型 ${order}: 模型 ID 不能为空。`)
    else if (ids.has(model.id)) issues.push(`模型 ID「${model.id}」重复。`)
    ids.add(model.id)
    if (!model.input.length) issues.push(`模型「${model.id || order}」: 至少选择一种输入类型。`)
    if (model.contextWindow !== undefined && !positiveInteger(model.contextWindow)) {
      issues.push(`模型「${model.id || order}」: 上下文长度需为正整数。`)
    }
    if (model.maxTokens !== undefined && !positiveInteger(model.maxTokens)) {
      issues.push(`模型「${model.id || order}」: 最大输出需为正整数。`)
    }
  }
  return issues
}

/** 校验整份设置；返回中文问题列表。 */
export function settingsIssues(settings: AiSettings): string[] {
  const issues: string[] = []
  const providers = Object.values(settings.providers)
  if (!providers.length) issues.push('还没有服务商。')
  for (const provider of providers) issues.push(...providerIssues(provider))
  if (settings.defaultModel && !selectionExists(settings, settings.defaultModel)) {
    issues.push('默认模型已失效，请重新选择。')
  }
  return issues
}

/** 写入/替换一个服务商；没有默认模型时采用它的第一个模型。 */
export function upsertProvider(settings: AiSettings, provider: AiProviderConfig): AiSettings {
  const next: AiSettings = {
    ...settings,
    providers: { ...settings.providers, [provider.id]: cloneProvider(provider) }
  }
  if (!settings.defaultModel && provider.models.length) {
    next.defaultModel = { provider: provider.id, model: provider.models[0].id }
  }
  return ensureSelection(next)
}

/** 删除服务商；默认模型指向它时退回第一个可用模型。 */
export function removeProvider(settings: AiSettings, id: string): AiSettings {
  const providers = { ...settings.providers }
  delete providers[id]
  return ensureSelection({ ...settings, providers })
}

/** 设置默认模型；指向不存在的目标时抛错（界面应在调用前拦下）。 */
export function setDefaultModel(settings: AiSettings, selection: AiModelSelection): AiSettings {
  if (!selectionExists(settings, selection)) throw new Error('所选模型不存在，请刷新设置后重试')
  return { ...settings, defaultModel: { ...selection } }
}

/** 设置温度，收敛到 0~1。 */
export function setTemperature(settings: AiSettings, value: number): AiSettings {
  return { ...settings, temperature: clampTemperature(value) }
}

/** 选择器里展示的一行：服务商 + 模型 + 是否识图。 */
export interface AiSelectionOption {
  provider: string
  providerName: string
  model: string
  modelName: string
  vision: boolean
}

/** 展开全部可选模型，按服务商配置顺序与模型顺序排列。 */
export function selectionOptions(settings: AiSettings): AiSelectionOption[] {
  const options: AiSelectionOption[] = []
  for (const provider of Object.values(settings.providers)) {
    for (const model of provider.models) {
      options.push({
        provider: provider.id,
        providerName: provider.displayName,
        model: model.id,
        modelName: model.name,
        vision: modelSupportsVision(model)
      })
    }
  }
  return options
}

/** 默认模型的展示文案；未选择时给出引导。 */
export function selectionLabel(settings: AiSettings): string {
  const resolved = resolveSelection(settings)
  if (!resolved) return '选择模型'
  return resolved.model.name || resolved.model.id
}
