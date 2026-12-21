/**
 * 模型接入模块的类型词汇（对齐 DeepSeek Harness 的「添加模型」模块）：
 *
 * - `AiProviderConfig` 相当于 DSH 的一条 provider route（配置键即永久 id）；
 * - `AiModel` 相当于 route 的模型目录条目（id / 名称 / 容量 / 输入模态）；
 * - 凭据在设置里只保留 `credentialRef`，明文交给系统凭据管理器；
 * - `AiRoute` 是解析后的「这次请求由谁服务」，与配置解耦，便于测试与替换。
 *
 * 目前只实现 OpenAI 兼容协议；新增协议时在 protocols.ts 的 PROTOCOLS 表里注册，
 * 其余模块按 `AiProtocol` 读取，不需要改动调用方。
 */

/** 已支持的线上协议；扩展时同时更新 protocols.ts 的 PROTOCOLS 表。 */
export type AiProtocol = 'openai-completions'

/** 模型接受的输入类型。题目识别需要模型声明 `image`。 */
export type AiModality = 'text' | 'image'

/** 一个服务商下的一本模型条目。 */
export interface AiModel {
  /** 请求里 `model` 字段的值，在服务商内唯一。 */
  id: string
  /** 选择器与设置页展示的名称；缺省等于 id。 */
  name: string
  /** 上下文窗口（token）；未知时省略，不做猜测。 */
  contextWindow?: number
  /** 单次最大输出（token）；未知时省略。 */
  maxTokens?: number
  /** 输入模态，至少一项；识别题目的模型必须含 `image`。 */
  input: AiModality[]
}

/**
 * 一个服务商（provider route）。
 *
 * `id` 是永久标识：设置、凭据引用与日志都用它，创建后不提供改名（与 DSH 一致，
 * 需要改名时新增一个服务商再删除旧的）。
 */
export interface AiProviderConfig {
  id: string
  displayName: string
  api: AiProtocol
  baseURL: string
  /** 凭据引用名；设置里只存引用，明文在系统凭据管理器。 */
  credentialRef: string
  /** 模型目录，顺序即选择器与设置页的展示顺序。 */
  models: AiModel[]
  /**
   * 凭据管理器不可用时的明文兜底；仅由 store 在读写失败时维护，
   * 不参与界面展示，也不在界面草稿中回传。
   */
  plainKey?: string
}

/** 默认模型选择：新任务使用；null 表示尚未选择，界面据此阻止 AI 操作。 */
export interface AiModelSelection {
  provider: string
  model: string
}

/** AI 设置：服务商字典 + 默认模型 + 温度。 */
export interface AiSettings {
  providers: Record<string, AiProviderConfig>
  defaultModel: AiModelSelection | null
  temperature: number
}

/** 解析后可直接发请求的路由。 */
export interface AiRoute {
  provider: string
  displayName: string
  api: AiProtocol
  baseURL: string
  model: string
  /** 所选模型声明的输入模态，用于发请求前判断是否支持识图。 */
  input: AiModality[]
  /** 模型单次最大输出（token）；探测不到时省略，调用方按自己的上限发请求。 */
  maxTokens?: number
  apiKey: string
  temperature: number
}

/** 探测/测试连接用的草稿：只描述端点与凭据，不需要先保存。 */
export interface AiEndpointDraft {
  provider?: string
  api?: AiProtocol
  baseURL: string
  /** 探测时临时使用；不会写入任何存储。 */
  apiKey?: string
}

/** 凭据的三种草稿变更，与设置页「保存」语义一致。 */
export type AiCredentialChange = { kind: 'keep' } | { kind: 'set'; value: string } | { kind: 'remove' }

/** 一个服务商当前的凭据状态（界面只拿掩码，拿不到明文）。 */
export interface AiCredentialState {
  configured: boolean
  /** 已保存密钥的掩码预览；未配置时为空。 */
  masked?: string
}
