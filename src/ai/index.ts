/**
 * 模型接入模块的统一出口。
 *
 * 分层：
 * - types / errors / api-key / endpoint / credential-ref：纯词汇与规则；
 * - catalog / protocols：内置端点目录与线上协议适配；
 * - settings：设置归一化（含旧版结构迁移）、校验与增删改；
 * - credentials：系统凭据管理器读写（旧版密钥不做迁移）；
 * - client / tasks：请求与提示词任务。
 *
 * 界面与 store 只从本文件或具体子模块导入，避免再次出现「设置页直接拼请求」的写法。
 */

export * from './types'
export * from './errors'
export { sanitizeApiKey, apiKeyIssue } from './api-key'
export { baseUrlIssue, trimBaseUrl, modelInputFromId } from './endpoint'
export { credentialRefFor, maskApiKey } from './credential-ref'
export { PROVIDER_CATALOG, catalogProvider, cloneModels, addableCatalogProviders } from './catalog'
export { PROTOCOLS, PROTOCOL_CHOICES, protocolOf } from './protocols'
export {
  DEFAULT_TEMPERATURE,
  PROVIDER_ID_PATTERN,
  providerFromCatalog,
  cloneProvider,
  defaultAiSettings,
  normalizeAiSettings,
  selectionExists,
  ensureSelection,
  resolveSelection,
  modelSupportsVision,
  pickAutoModel,
  providerIssues,
  settingsIssues,
  upsertProvider,
  removeProvider,
  setDefaultModel,
  setTemperature,
  selectionOptions,
  selectionLabel
} from './settings'
export type { AiSelectionOption } from './settings'
export { readCredentials, writeCredential, removeCredential } from './credentials'
export { chat, discoverModels, fetchEndpointModels, testConnection } from './client'
export type { ChatContentPart, ChatMessage, ChatOptions, ConnectionResult } from './client'
export { recommendKnowledge, analyzeQuestion, generateAnswer } from './tasks'
export { generateMathFigure, buildFigureMessages, extractFigurePayload } from './figure'
export type { MathFigureRequest, MathFigureOutput, AiFigureInsertPayload } from './figure'
