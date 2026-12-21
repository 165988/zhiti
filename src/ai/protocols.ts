import { modelInputFromId } from './endpoint'
import { AiError } from './errors'
import type { AiModel, AiProtocol } from './types'

/**
 * 线上协议适配表，对齐 DSH `dsh-llm-pi-ai/provider.ts` 的 PROTOCOLS：
 * 接线方式、请求形状、返回解析都归协议所有，其余模块只认 `AiProtocol`。
 * 新增协议（OpenAI Responses / Anthropic Messages / Gemini）时在这里加一项，
 * 客户端与设置页不需要改动。
 */

/** 对话请求体；字段由协议映射到各自的线上写法。 */
export interface ProtocolChatInput {
  model: string
  messages: unknown[]
  temperature: number
  maxTokens: number
}

export interface AiProtocolAdapter {
  id: AiProtocol
  /** 设置页展示的协议名。 */
  label: string
  chatUrl(baseURL: string): string
  modelsUrl(baseURL: string): string
  headers(apiKey: string): Record<string, string>
  body(input: ProtocolChatInput): Record<string, unknown>
  /** 从对话返回体里取正文；空串交给调用方报「未返回内容」。 */
  extractText(data: unknown): string
  /** 从模型列表返回体里取候选模型；格式无法识别时抛 AiError。 */
  readListing(data: unknown): AiModel[]
}

/** OpenAI 兼容列表条目里可能出现的容量字段（DSH 的 readListing 同款启发式）。 */
interface ListingEntry {
  id?: unknown
  name?: unknown
  display_name?: unknown
  displayName?: unknown
  contextWindow?: unknown
  context_window?: unknown
  context_length?: unknown
  max_input_tokens?: unknown
  maxOutputTokens?: unknown
  max_output_tokens?: unknown
  maxTokens?: unknown
  max_tokens?: unknown
  limit?: { context?: unknown; output?: unknown } | null
  top_provider?: { max_completion_tokens?: unknown } | null
}

function positiveInteger(...candidates: readonly unknown[]): number | undefined {
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
  }
  return undefined
}

function nonEmptyString(...candidates: readonly unknown[]): string | undefined {
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

/**
 * 读取 OpenAI 兼容的 `GET /models`：标准 `data` 数组优先，其次网关常见的
 * `models` 对象（属性名即请求用 id）。单行坏数据跳过，不让整次探测失败。
 */
function readOpenAIListing(data: unknown): AiModel[] {
  const listing = data as { data?: unknown; models?: unknown } | null
  let rows: { key?: string; raw: unknown }[]
  if (Array.isArray(listing?.data)) {
    rows = (listing.data as unknown[]).map((raw) => ({ raw }))
  } else if (listing?.models && typeof listing.models === 'object' && !Array.isArray(listing.models)) {
    rows = Object.entries(listing.models as Record<string, unknown>)
      .filter(([, raw]) => raw !== null && typeof raw === 'object' && !Array.isArray(raw))
      .map(([key, raw]) => ({ key, raw }))
  } else {
    throw new AiError('server', '模型列表格式无法识别，请手动添加模型 ID。')
  }

  const models: AiModel[] = []
  const seen = new Set<string>()
  for (const { key, raw } of rows) {
    const entry = raw as ListingEntry | null
    const id = nonEmptyString(key, entry?.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const contextWindow = positiveInteger(
      entry?.contextWindow,
      entry?.context_window,
      entry?.context_length,
      entry?.max_input_tokens,
      entry?.limit?.context
    )
    const maxTokens = positiveInteger(
      entry?.maxOutputTokens,
      entry?.max_output_tokens,
      entry?.maxTokens,
      entry?.max_tokens,
      entry?.limit?.output,
      entry?.top_provider?.max_completion_tokens
    )
    models.push({
      id,
      name: nonEmptyString(entry?.name, entry?.display_name, entry?.displayName) ?? id,
      input: modelInputFromId(id),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens })
    })
  }
  return models
}

function extractOpenAIText(data: unknown): string {
  const raw = (data as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content
  if (typeof raw === 'string') return raw.trim()
  if (Array.isArray(raw)) {
    return raw
      .map((part) => (typeof part === 'string' ? part : ((part as { text?: string })?.text ?? '')))
      .join('')
      .trim()
  }
  return ''
}

const openAIChatCompletions: AiProtocolAdapter = {
  id: 'openai-completions',
  label: 'OpenAI 兼容',
  chatUrl: (baseURL) => `${baseURL}/chat/completions`,
  modelsUrl: (baseURL) => `${baseURL}/models`,
  headers: (apiKey) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`
  }),
  body: ({ model, messages, temperature, maxTokens }) => ({
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream: false
  }),
  extractText: extractOpenAIText,
  readListing: readOpenAIListing
}

export const PROTOCOLS: Record<AiProtocol, AiProtocolAdapter> = {
  'openai-completions': openAIChatCompletions
}

/** 协议能力表；未知协议（例如旧配置写入的值）在请求前报可读错误。 */
export function protocolOf(api: AiProtocol): AiProtocolAdapter {
  const adapter = PROTOCOLS[api]
  if (!adapter) {
    throw new AiError('config', `不支持该接口类型，请改用 OpenAI 兼容接口。`)
  }
  return adapter
}

/** 设置页的协议选项；目前只有 OpenAI 兼容一种，表结构便于后续扩展。 */
export const PROTOCOL_CHOICES: readonly { id: AiProtocol; label: string }[] = Object.values(PROTOCOLS).map(
  (adapter) => ({ id: adapter.id, label: adapter.label })
)
