import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AiError,
  apiKeyIssue,
  chat,
  discoverModels,
  fetchEndpointModels,
  normalizeAiSettings,
  pickAutoModel,
  providerFromCatalog,
  providerIssues,
  sanitizeApiKey,
  testConnection
} from '../../src/ai'
import type { AiModel, AiProviderConfig, AiRoute } from '../../src/ai/types'

const route: AiRoute = {
  provider: 'deepseek',
  displayName: 'DeepSeek',
  api: 'openai-completions',
  baseURL: 'https://api.example.com/v1',
  model: 'test-model',
  input: ['text'],
  apiKey: 'sk-test-123',
  temperature: 0.2
}

const visionRoute: AiRoute = { ...route, input: ['text', 'image'] }

/** chat/listModels 只用到 ok/status/headers.get/text/json，用最小替身避免依赖环境 Response */
function res(status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
    text: async () => text,
    json: async () => JSON.parse(text)
  }
}

function ok(content: unknown) {
  return res(200, { choices: [{ message: { content } }] })
}

const userMessage = [{ role: 'user' as const, content: 'hi' }]
const visionMessage = [
  {
    role: 'user' as const,
    content: [
      { type: 'text' as const, text: 'transcribe' },
      { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AAAA' } }
    ]
  }
]

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('sanitizeApiKey / apiKeyIssue', () => {
  it('去掉空白、零宽字符与 BOM', () => {
    expect(sanitizeApiKey(' sk-\u200Babc\ndef\uFEFF ')).toBe('sk-abcdef')
  })
  it('合法 ASCII 密钥通过，中文/全角给出中文提示，空密钥提示未填写', () => {
    expect(apiKeyIssue('sk-abc_123')).toBeNull()
    expect(apiKeyIssue('sk-密钥')).toContain('非法字符')
    expect(apiKeyIssue('')).toContain('请填写')
  })
})

describe('normalizeAiSettings 迁移与归一化', () => {
  it('全新安装不预置任何服务商与模型', () => {
    const result = normalizeAiSettings(undefined)
    expect(result.providers).toEqual({})
    expect(result.defaultModel).toBeNull()
    expect(result.temperature).toBe(0.2)
  })

  it('内置目录只提供端点与协议，不预置模型清单', () => {
    const deepseek = providerFromCatalog('deepseek')
    expect(deepseek.baseURL).toBe('https://api.deepseek.com')
    expect(deepseek.models).toEqual([])
    expect(providerFromCatalog('qwen').models).toEqual([])
    // 还没添加模型时不可保存
    expect(providerIssues(deepseek).join('\n')).toContain('至少添加一个模型')
  })

  it('旧版 profiles 迁移为可编辑的服务商，模型 id 原样保留', () => {
    const result = normalizeAiSettings({
      provider: 'qwen',
      profiles: {
        deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        qwen: { baseUrl: 'https://gw.example.com/v1', model: 'qwen-vl-plus' },
        custom: { baseUrl: 'https://custom.example.com/v1', model: 'my-vl-model' }
      },
      temperature: 0.5
    })
    expect(Object.keys(result.providers).sort()).toEqual(['custom', 'deepseek', 'qwen'])
    expect(result.providers.qwen.baseURL).toBe('https://gw.example.com/v1')
    expect(result.providers.qwen.models.map((model) => model.id)).toEqual(['qwen-vl-plus'])
    // 识图能力按名称启发式补齐
    expect(result.providers.custom.models.find((model) => model.id === 'my-vl-model')?.input).toEqual(['text', 'image'])
    expect(result.defaultModel).toEqual({ provider: 'qwen', model: 'qwen-vl-plus' })
    expect(result.temperature).toBe(0.5)
  })

  it('更早的单配置保留模型，明文密钥不再迁移', () => {
    const result = normalizeAiSettings({
      provider: 'qwen',
      model: 'qwen-plus',
      visionModel: 'qwen-vl-max',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'sk-legacy'
    })
    expect(result.defaultModel?.model).toBe('qwen-vl-max')
    expect(result.providers.qwen.models.map((model) => model.id)).toEqual(['qwen-vl-max'])
    expect(result.providers.qwen.plainKey).toBeUndefined()
  })

  it('新版 providers 保留顺序、模型与默认模型', () => {
    const result = normalizeAiSettings({
      providers: {
        first: { displayName: '甲', baseURL: 'https://a.example.com/v1', models: [{ id: 'm1' }, { id: 'm2' }] },
        second: { displayName: '乙', baseURL: 'https://b.example.com/v1', models: [{ id: 'n1', input: ['image'] }] }
      },
      defaultModel: { provider: 'second', model: 'n1' },
      temperature: 0.3
    })
    expect(Object.keys(result.providers)).toEqual(['first', 'second'])
    expect(result.providers.first.models).toHaveLength(2)
    expect(result.providers.second.models[0].input).toEqual(['image'])
    expect(result.defaultModel).toEqual({ provider: 'second', model: 'n1' })
  })

  it('失效的默认模型退回第一个可用模型；没有模型的条目被丢弃', () => {
    const result = normalizeAiSettings({
      providers: {
        broken: { displayName: '坏的', baseURL: 'https://x.example.com/v1', models: [] },
        good: { displayName: '好的', baseURL: 'https://y.example.com/v1', models: [{ id: 'ok-model' }] }
      },
      defaultModel: { provider: 'broken', model: 'nope' }
    })
    expect(Object.keys(result.providers)).toEqual(['good'])
    expect(result.defaultModel).toEqual({ provider: 'good', model: 'ok-model' })
  })

  it('温度越界收敛到 0~1，非法值回退默认值', () => {
    expect(normalizeAiSettings({ temperature: 5 }).temperature).toBe(1)
    expect(normalizeAiSettings({ temperature: -2 }).temperature).toBe(0)
    expect(normalizeAiSettings({ temperature: 'abc' }).temperature).toBe(0.2)
  })

  it('未知协议字段不会丢弃服务商', () => {
    const result = normalizeAiSettings({
      providers: { gw: { baseURL: 'https://gw.example.com/v1', api: 'whatever', models: [{ id: 'm' }] } }
    })
    expect(result.providers.gw.api).toBe('openai-completions')
    expect(result.providers.gw.credentialRef).toBe('zhiti/ai/gw')
  })
})

describe('providerIssues 校验', () => {
  function sampleProvider(): AiProviderConfig {
    return {
      id: 'deepseek',
      displayName: 'DeepSeek',
      api: 'openai-completions',
      baseURL: 'https://api.deepseek.com',
      credentialRef: 'zhiti/ai/deepseek',
      models: [{ id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', input: ['text', 'image'] }]
    }
  }

  it('带模型的配置合法', () => {
    expect(providerIssues(sampleProvider())).toEqual([])
  })

  it('从目录采用但还没添加模型时不可保存', () => {
    expect(providerIssues(providerFromCatalog('deepseek')).join('\n')).toContain('至少添加一个模型')
  })

  it('拒绝非法服务商代号、空地址与重复模型', () => {
    const provider = sampleProvider()
    provider.id = 'Bad ID'
    provider.baseURL = 'ftp://example.com'
    provider.models.push({ ...provider.models[0] })
    const issues = providerIssues(provider).join('\n')
    expect(issues).toContain('服务商代号')
    expect(issues).toContain('https')
    expect(issues).toContain('重复')
  })

  it('拒绝缺少模型与非法容量', () => {
    const provider = sampleProvider()
    provider.models = []
    expect(providerIssues(provider).join('\n')).toContain('至少添加一个模型')
    provider.models = [{ id: 'm', name: 'm', input: ['text'], contextWindow: 0 }]
    expect(providerIssues(provider).join('\n')).toContain('上下文长度')
  })
})

describe('pickAutoModel', () => {
  it('排除非对话模型并优先识图模型', () => {
    const models: AiModel[] = [
      { id: 'text-embedding-v3', name: '', input: ['text'] },
      { id: 'my-chat', name: '', input: ['text'] },
      { id: 'my-vl-model', name: '', input: ['text', 'image'] }
    ]
    expect(pickAutoModel(models)?.id).toBe('my-vl-model')
  })
  it('无识图模型时取第一个对话模型；空列表返回 null', () => {
    expect(
      pickAutoModel([
        { id: 'embed-1', name: '', input: ['text'] },
        { id: 'chat-1', name: '', input: ['text'] }
      ])?.id
    ).toBe('chat-1')
    expect(pickAutoModel([])).toBeNull()
  })
})

describe('chat 配置校验', () => {
  it('密钥含中文时在发请求前报中文配置错误', async () => {
    await expect(chat({ ...route, apiKey: 'sk-中文' }, userMessage)).rejects.toMatchObject({ kind: 'config' })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('缺少密钥报配置错误', async () => {
    await expect(chat({ ...route, apiKey: '' }, userMessage)).rejects.toMatchObject({ kind: 'config' })
  })
  it('明文 http 远端被拒绝，本机回环放行', async () => {
    await expect(chat({ ...route, baseURL: 'http://remote.example.com/v1' }, userMessage)).rejects.toMatchObject({
      kind: 'config'
    })
    vi.mocked(fetch).mockResolvedValue(ok('ok') as unknown as Response)
    await expect(chat({ ...route, baseURL: 'http://127.0.0.1:11434/v1' }, userMessage)).resolves.toBe('ok')
  })
  it('模型未声明图片输入时在发请求前拦下识图任务', async () => {
    const error = await chat(route, visionMessage).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AiError)
    expect((error as AiError).kind).toBe('model')
    expect((error as AiError).message).toContain('识图')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('chat 错误映射与重试', () => {
  it('401 映射为密钥错误', async () => {
    vi.mocked(fetch).mockResolvedValue(res(401, { error: { message: 'invalid key' } }) as unknown as Response)
    await expect(chat(route, userMessage)).rejects.toMatchObject({ kind: 'auth', status: 401 })
  })
  it('429 自动重试后成功', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch)
      .mockResolvedValueOnce(res(429, { error: { message: 'rate limit' } }) as unknown as Response)
      .mockResolvedValueOnce(ok('ok') as unknown as Response)
    const promise = chat(route, userMessage)
    await vi.advanceTimersByTimeAsync(1000)
    await expect(promise).resolves.toBe('ok')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('429 重试耗尽映射为额度错误', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch).mockResolvedValue(res(429, {}) as unknown as Response)
    const promise = chat(route, userMessage)
    const assertion = expect(promise).rejects.toMatchObject({ kind: 'quota' })
    await vi.advanceTimersByTimeAsync(4000)
    await assertion
    expect(fetch).toHaveBeenCalledTimes(3)
  })
  it('识图请求遇服务商拒绝仍给出更换模型提示', async () => {
    vi.mocked(fetch).mockResolvedValue(
      res(400, { error: { message: 'This model does not support image input' } }) as unknown as Response
    )
    const error = await chat(visionRoute, visionMessage).catch((e: unknown) => e)
    expect((error as AiError).kind).toBe('model')
    expect((error as AiError).message).toContain('识图')
  })
  it('网络错误自动重试后成功；耗尽后映射为网络错误', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(ok('ok') as unknown as Response)
    const promise = chat(route, userMessage)
    await vi.advanceTimersByTimeAsync(1000)
    await expect(promise).resolves.toBe('ok')

    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
    const failed = chat(route, userMessage)
    const assertion = expect(failed).rejects.toMatchObject({ kind: 'network' })
    await vi.advanceTimersByTimeAsync(4000)
    await assertion
  })
  it('超时映射为超时错误', async () => {
    vi.mocked(fetch).mockImplementation(
      (_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        }) as unknown as Promise<Response>
    )
    await expect(chat(route, userMessage, { timeoutMs: 20 })).rejects.toMatchObject({ kind: 'timeout' })
  })
  it('多模态 content 数组拼接为文本；空内容映射为空响应错误', async () => {
    vi.mocked(fetch).mockResolvedValue(
      ok([
        { type: 'text', text: 'a' },
        { type: 'text', text: 'b' }
      ]) as unknown as Response
    )
    await expect(chat(route, userMessage)).resolves.toBe('ab')
    vi.mocked(fetch).mockResolvedValue(ok('   ') as unknown as Response)
    await expect(chat(route, userMessage)).rejects.toMatchObject({ kind: 'empty' })
  })
})

describe('fetchEndpointModels / discoverModels', () => {
  it('解析标准 data 数组并去重，附带容量字段', async () => {
    vi.mocked(fetch).mockResolvedValue(
      res(200, {
        data: [{ id: 'b', context_length: 8192 }, { id: 'a', limit: { output: 4096 } }, { id: 'a' }]
      }) as unknown as Response
    )
    const models = await fetchEndpointModels({ baseURL: 'https://api.example.com/v1', apiKey: 'sk-1' })
    expect(models.map((model) => model.id)).toEqual(['b', 'a'])
    expect(models[0].contextWindow).toBe(8192)
    expect(models[1].maxTokens).toBe(4096)
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('https://api.example.com/v1/models')
  })

  it('解析网关的 models 对象（属性名即模型 id）', async () => {
    vi.mocked(fetch).mockResolvedValue(
      res(200, { models: { 'my-vl': { name: '视觉模型' }, real: { id: 'ignored' } } }) as unknown as Response
    )
    const models = await fetchEndpointModels({ baseURL: 'https://api.example.com/v1' })
    expect(models.map((model) => model.id)).toEqual(['my-vl', 'real'])
    expect(models[0].input).toEqual(['text', 'image'])
    expect(models[0].name).toBe('视觉模型')
  })

  it('无法识别的列表格式给出可操作提示', async () => {
    vi.mocked(fetch).mockResolvedValue(res(200, { hello: 'world' }) as unknown as Response)
    await expect(fetchEndpointModels({ baseURL: 'https://api.example.com/v1' })).rejects.toMatchObject({
      kind: 'server'
    })
  })

  it('即使端点与内置目录相同也请求接口，不拿目录当接口结果', async () => {
    vi.mocked(fetch).mockResolvedValue(
      res(200, { data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] }) as unknown as Response
    )
    const models = await discoverModels({ provider: 'deepseek', baseURL: 'https://api.deepseek.com/v1/' })
    expect(models.map((model) => model.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro'])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('https://api.deepseek.com/v1/models')
  })

  it('探测结果只采用接口返回的 id 与名称启发式', async () => {
    vi.mocked(fetch).mockResolvedValue(
      res(200, { data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] }) as unknown as Response
    )
    const models = await discoverModels({ provider: 'deepseek', baseURL: 'https://api.deepseek.com/v1' })
    expect(models.map((model) => model.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro'])
    expect(models[0].name).toBe('deepseek-flash')
    expect(models[0].input).toEqual(['text', 'image'])
  })

  it('自定义服务商的未知模型保持接口返回的 id 与名称启发式', async () => {
    vi.mocked(fetch).mockResolvedValue(res(200, { data: [{ id: 'gw-model' }, { id: 'my-vl' }] }) as unknown as Response)
    const models = await discoverModels({ provider: 'gw', baseURL: 'https://gw.example.com/v1' })
    expect(models.map((model) => model.id)).toEqual(['gw-model', 'my-vl'])
    expect(models[0].input).toEqual(['text'])
    expect(models[1].input).toEqual(['text', 'image'])
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('testConnection', () => {
  it('/models 可用时不消耗对话额度', async () => {
    vi.mocked(fetch).mockResolvedValue(res(200, { data: [{ id: 'a' }, { id: 'b' }] }) as unknown as Response)
    const result = await testConnection(route)
    expect(result.modelCount).toBe(2)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('网关无 /models 时回退最小对话', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(res(404, {}) as unknown as Response)
      .mockResolvedValueOnce(ok('连接成功') as unknown as Response)
    const result = await testConnection(route)
    expect(result.modelCount).toBeNull()
    expect(result.reply).toBe('连接成功')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('密钥错误直接抛出不再回退', async () => {
    vi.mocked(fetch).mockResolvedValue(res(401, {}) as unknown as Response)
    await expect(testConnection(route)).rejects.toMatchObject({ kind: 'auth' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
