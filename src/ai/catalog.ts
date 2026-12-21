import type { AiModel, AiProtocol } from './types'

/**
 * 内置服务商目录，对齐 DSH 的「已安装目录」：只给出端点、协议与显示名，
 * 不保存任何密钥，也不预置模型清单。
 *
 * 模型一律来自服务商接口（「获取可用模型」）或用户手动添加，避免界面里出现
 * 账号实际不可用的「假模型」。目录条目只负责把端点填好，用户仍可逐项修改。
 */

export interface AiCatalogProvider {
  id: string
  displayName: string
  api: AiProtocol
  baseURL: string
}

export const PROVIDER_CATALOG: readonly AiCatalogProvider[] = [
  {
    id: 'deepseek',
    displayName: 'DeepSeek',
    api: 'openai-completions',
    // 官方文档的 OpenAI 兼容地址；旧的 /v1 后缀仍可用，但新安装不必带
    baseURL: 'https://api.deepseek.com'
  },
  {
    id: 'qwen',
    displayName: '通义千问',
    api: 'openai-completions',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  },
  {
    id: 'moonshot',
    displayName: 'Moonshot Kimi',
    api: 'openai-completions',
    baseURL: 'https://api.moonshot.cn/v1'
  },
  {
    id: 'zhipu',
    displayName: '智谱 GLM',
    api: 'openai-completions',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4'
  },
  {
    id: 'openai',
    displayName: 'OpenAI',
    api: 'openai-completions',
    baseURL: 'https://api.openai.com/v1'
  }
]

/** 按 id 查目录条目；自定义服务商返回 undefined。 */
export function catalogProvider(id: string): AiCatalogProvider | undefined {
  return PROVIDER_CATALOG.find((entry) => entry.id === id)
}

/** 深拷贝模型列表：设置页草稿必须拿独立副本，不能与共享常量共用同一份数组。 */
export function cloneModels(models: readonly AiModel[]): AiModel[] {
  return models.map((item) => ({ ...item, input: [...item.input] }))
}

/** 目录里尚未配置的服务商 id 列表，供「添加模型提供商」选择。 */
export function addableCatalogProviders(configuredIds: readonly string[]): AiCatalogProvider[] {
  const used = new Set(configuredIds)
  return PROVIDER_CATALOG.filter((entry) => !used.has(entry.id))
}
