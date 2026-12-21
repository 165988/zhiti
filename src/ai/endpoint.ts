import type { AiModality } from './types'

/**
 * 端点地址的校验与归一化，设置页与请求层共用一套规则：
 * 密钥走 Authorization 头，因此禁止发往明文 http 远端，只放行 https 与本机回环地址
 * （本地 Ollama / LM Studio 等）。
 */

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1']

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.includes(hostname.toLowerCase())
}

/** 去掉尾部斜杠：后续统一拼 `/chat/completions` 与 `/models`。 */
export function trimBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

/** 返回中文问题描述；null 表示地址可用。 */
export function baseUrlIssue(raw: string): string | null {
  const value = trimBaseUrl(raw)
  if (!value) return '请填写接口地址。'
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return '接口地址格式不正确。'
  }
  if (url.protocol === 'https:') return null
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return null
  return '接口地址需以 https 开头（本机服务除外）。'
}

/**
 * 识图模型的名称启发式：只用于接口返回的模型（接口通常只给 id）。
 * 宁可保守：猜错成「支持图片」会让请求在服务商侧失败，保存后可在
 * 模型「选项」里按实际情况修改。
 */
const VISION_HINT =
  /(^|[-_.])(vl|vision|omni|multimodal)([-_.]|$)|deepseek-flash|qwen3\.8-(max|flash)|qwen3\.7-plus|qwen3\.6-(plus|flash)|kimi-k3|kimi-k2\.[5-7]|glm-5\.3-flash|glm-4v|qwen-vl|gpt-4o|gpt-4\.[1-9]|gpt-[5-9]|llava|pixtral|internvl/i

/** 由模型 id 猜测输入模态；未知时按纯文本处理（与 DSH 的保守默认一致）。 */
export function modelInputFromId(id: string): AiModality[] {
  return VISION_HINT.test(id) ? ['text', 'image'] : ['text']
}
