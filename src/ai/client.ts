import { apiKeyIssue, sanitizeApiKey } from './api-key'
import { baseUrlIssue, trimBaseUrl } from './endpoint'
import { AiError } from './errors'
import { protocolOf } from './protocols'
import type { AiEndpointDraft, AiModel, AiRoute } from './types'

/** 多模态内容片段：文字或图片（OpenAI 兼容写法）。 */
export type ChatContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ChatContentPart[]
}

export interface ChatOptions {
  maxTokens?: number
  timeoutMs?: number
  temperature?: number
}

interface PreparedRequest {
  baseURL: string
  apiKey: string
  model: string
  api: AiRoute['api']
}

/** 请求前统一校验路由：把配置问题在发请求前变成可操作的中文提示。 */
function prepare(route: AiRoute): PreparedRequest {
  const apiKey = sanitizeApiKey(route.apiKey)
  if (!apiKey) throw new AiError('config', '请先在设置中填写 API 密钥。')
  const issue = apiKeyIssue(apiKey)
  if (issue) throw new AiError('config', issue)
  const baseURL = trimBaseUrl(route.baseURL)
  const urlIssue = baseUrlIssue(baseURL)
  if (urlIssue) throw new AiError('config', urlIssue)
  const model = route.model.trim()
  if (!model) throw new AiError('config', '请先在设置中选择模型。')
  return { baseURL, apiKey, model, api: route.api }
}

/** 请求里是否带图片；带了就必须确认模型声明了 image 输入。 */
function usesVision(messages: readonly ChatMessage[]): boolean {
  return messages.some(
    (message) => Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url')
  )
}

/** 优先取接口返回的 error.message，比裸 HTML/文本更有诊断价值。 */
async function errorDetail(response: Response): Promise<string> {
  const text = await response.text().catch(() => '')
  try {
    const data = JSON.parse(text) as { error?: { message?: string }; message?: string }
    const message = data?.error?.message ?? data?.message
    if (typeof message === 'string' && message.trim()) return message.trim()
  } catch {
    /* 非 JSON body，直接用原文 */
  }
  return text.trim()
}

function httpError(status: number, detail: string, withImage: boolean): AiError {
  const suffix = detail ? `：${detail.slice(0, 160)}` : ''
  if (status === 401 || status === 403) {
    return new AiError('auth', `API 密钥无效或无权限（${status}），请检查密钥。`, status)
  }
  if (status === 429) {
    return new AiError('quota', '调用频率或额度受限（429），请稍后再试。', status)
  }
  if (status === 404) {
    return new AiError('config', `接口或模型不存在（404），请检查接口地址与模型 ID${suffix}`, status)
  }
  if (
    withImage &&
    (status === 400 || status === 415 || status === 422) &&
    /image|vision|multimodal|图片|识图|视觉/i.test(detail)
  ) {
    return new AiError('model', `当前模型不支持图片（${status}），请更换识图模型${suffix}`, status)
  }
  if (status >= 500) {
    return new AiError('server', `AI 服务暂时不可用（${status}），请稍后再试${suffix}`, status)
  }
  return new AiError('server', `AI 接口返回 ${status}${suffix}`, status)
}

/** 限流/服务端错误自动重试两次，退避 1s、3s；Retry-After 优先（上限 8s）。 */
const RETRY_DELAYS_MS = [1000, 3000]

function retryDelay(attempt: number, retryAfter: string | null): number {
  const base = RETRY_DELAYS_MS[attempt - 1] ?? 3000
  if (retryAfter) {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(8000, Math.max(base, seconds * 1000))
  }
  return base
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 通用对话请求：content 支持纯文本或 OpenAI 多模态数组（文字 + 图片）。
 *
 * 发请求前会检查模型声明的输入模态：当前模型没声明 `image` 时直接给出可操作提示，
 * 而不是等服务商返回一个难懂的 400。
 */
export async function chat(route: AiRoute, messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
  const { baseURL, apiKey, model, api } = prepare(route)
  const adapter = protocolOf(api)
  const withImage = usesVision(messages)
  if (withImage && !route.input.includes('image')) {
    throw new AiError('model', `模型「${model}」不支持图片，请更换识图模型。`)
  }
  const timeoutMs = options.timeoutMs ?? 45000
  const body = JSON.stringify(
    adapter.body({
      model,
      messages,
      temperature: options.temperature ?? route.temperature,
      maxTokens: options.maxTokens ?? 1024
    })
  )

  for (let attempt = 1; attempt <= RETRY_DELAYS_MS.length + 1; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(adapter.chatUrl(baseURL), {
        method: 'POST',
        headers: adapter.headers(apiKey),
        body,
        signal: controller.signal
      })
      if (!response.ok) {
        const detail = await errorDetail(response)
        const retryable = response.status === 429 || response.status >= 500
        if (retryable && attempt <= RETRY_DELAYS_MS.length) {
          await sleep(retryDelay(attempt, response.headers.get('retry-after')))
          continue
        }
        throw httpError(response.status, detail, withImage)
      }
      const data = await response.json().catch(() => null)
      const content = adapter.extractText(data)
      if (!content) throw new AiError('empty', 'AI 未返回内容，请重试。')
      return content
    } catch (error) {
      if (error instanceof AiError) throw error
      if ((error as Error).name === 'AbortError') {
        throw new AiError(
          'timeout',
          `AI 响应超时（${Math.round(timeoutMs / 1000)} 秒），请稍后重试。`,
          undefined,
          error
        )
      }
      // 网络层错误（断网、DNS、跨域）可重试；重试耗尽后给出可操作提示
      if (attempt <= RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt - 1])
        continue
      }
      throw new AiError('network', '无法连接 AI 服务，请检查网络与接口地址。', undefined, error)
    } finally {
      clearTimeout(timer)
    }
  }
  throw new AiError('network', '无法连接 AI 服务，请稍后重试。')
}

/**
 * 询问端点有哪些模型（网络请求，不读内置目录）。
 *
 * 与 DSH 的模型探测同一套读法：标准 `data` 数组或网关常见的 `models` 对象；
 * 端点不提供 `/models` 时由调用方提示手动录入。探测不写入任何存储。
 */
export async function fetchEndpointModels(draft: AiEndpointDraft): Promise<AiModel[]> {
  const api = draft.api ?? 'openai-completions'
  const adapter = protocolOf(api)
  const baseURL = trimBaseUrl(draft.baseURL)
  const urlIssue = baseUrlIssue(baseURL)
  if (urlIssue) throw new AiError('config', urlIssue)
  const apiKey = sanitizeApiKey(draft.apiKey ?? '')
  if (apiKey) {
    const issue = apiKeyIssue(apiKey)
    if (issue) throw new AiError('config', issue)
  }
  const url = adapter.modelsUrl(baseURL)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const response = await fetch(url, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: controller.signal
    })
    if (!response.ok) {
      const error = httpError(response.status, await errorDetail(response), false)
      if (error.status === 404) {
        throw new AiError('config', '该服务商不支持获取模型列表，请手动添加模型 ID。', 404)
      }
      throw error
    }
    const data = await response.json().catch(() => null)
    const models = adapter.readListing(data)
    if (!models.length) {
      throw new AiError('empty', '服务商未返回模型，请手动添加模型 ID。')
    }
    return models
  } catch (error) {
    if (error instanceof AiError) throw error
    if ((error as Error).name === 'AbortError') {
      throw new AiError('timeout', '获取模型列表超时，请重试。', undefined, error)
    }
    throw new AiError('network', '无法获取模型列表，请检查网络与接口地址。', undefined, error)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 设置页「获取可用模型」：始终询问端点，列表以接口真实返回为准。
 *
 * 内置目录不再提供模型清单，探测结果直接采用接口返回的 id / 名称与容量；
 * 输入模态按模型 id 的保守启发式推断（见 endpoint.ts），保存后可在模型
 * 「选项」里逐项修改。
 */
export async function discoverModels(draft: AiEndpointDraft): Promise<AiModel[]> {
  return fetchEndpointModels(draft)
}

export interface ConnectionResult {
  latencyMs: number
  /** /models 可用时返回模型数量；网关不提供 /models 时为 null */
  modelCount: number | null
  reply?: string
}

/** 测试连接：优先走 /models（不消耗对话额度）；网关无 /models 时回退一次最小对话。 */
export async function testConnection(route: AiRoute): Promise<ConnectionResult> {
  const started = performance.now()
  try {
    const models = await fetchEndpointModels({
      provider: route.provider,
      api: route.api,
      baseURL: route.baseURL,
      apiKey: route.apiKey
    })
    return { latencyMs: Math.round(performance.now() - started), modelCount: models.length }
  } catch (error) {
    if (error instanceof AiError && (error.status === 404 || error.status === 405)) {
      const reply = await chat(route, [{ role: 'user', content: '请回复“连接成功”四个字。' }], {
        maxTokens: 32,
        timeoutMs: 20000
      })
      return { latencyMs: Math.round(performance.now() - started), modelCount: null, reply }
    }
    throw error
  }
}
