import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const hoisted = vi.hoisted(() => ({
  state: { settings: { ai: null as unknown } },
  security: { keyStorage: 'none' },
  mask: null as string | null,
  saveAiProvider: vi.fn(async (_provider: unknown, _change: unknown) => {})
}))

vi.mock('../../src/store', () => ({
  state: hoisted.state,
  security: hoisted.security,
  aiCredentialMask: () => hoisted.mask,
  aiKeyFor: () => '',
  aiModelLabel: () => '选择模型',
  aiRoute: () => null,
  saveAiProvider: hoisted.saveAiProvider,
  removeAiProvider: vi.fn(async () => {}),
  selectAiModel: vi.fn(async () => {}),
  saveAiTemperature: vi.fn(async () => {})
}))

import AiModelsSection from '../../src/components/settings/AiModelsSection.vue'
import AiProviderEditor from '../../src/components/settings/AiProviderEditor.vue'
import { normalizeAiSettings } from '../../src/ai'
import type { AiProviderConfig } from '../../src/ai/types'

beforeEach(() => {
  hoisted.mask = null
})

function mountSection() {
  hoisted.state.settings = { ai: normalizeAiSettings(undefined) }
  return mount(AiModelsSection, { global: { stubs: { teleport: true } } })
}

async function openAddDialog(wrapper: ReturnType<typeof mountSection>) {
  const addButton = wrapper.findAll('button').find((button) => button.text().includes('添加模型提供商'))
  expect(addButton).toBeTruthy()
  await addButton!.trigger('click')
}

const initial: AiProviderConfig = {
  id: 'deepseek',
  displayName: 'DeepSeek',
  api: 'openai-completions',
  baseURL: 'https://api.deepseek.com',
  credentialRef: 'zhiti/ai/deepseek',
  models: [{ id: 'deepseek-chat', name: 'deepseek-chat', input: ['text'] }]
}

function mountEditor() {
  return mount(AiProviderEditor, {
    props: { mode: 'edit', initial, existingIds: [] },
    global: { stubs: { teleport: true } }
  })
}

describe('设置页模型区', () => {
  it('默认不预置任何提供商与模型', () => {
    const wrapper = mountSection()
    expect(wrapper.text()).toContain('默认模型')
    expect(wrapper.text()).toContain('还没有服务商')
    expect(wrapper.text()).toContain('添加模型提供商')
    expect(wrapper.text()).not.toContain('DeepSeek')
    expect(wrapper.findAll('input.model-id').length).toBe(0)
    expect(wrapper.findAll('select').length).toBe(1)
  })

  it('从内置目录添加服务商只带入端点，模型目录保持为空', async () => {
    const wrapper = mountSection()
    await openAddDialog(wrapper)

    expect(wrapper.text()).toContain('添加方式')
    const selects = wrapper.findAll('select')
    expect(selects.length).toBe(2)
    await selects[1].setValue('qwen')
    await selects[1].trigger('change')

    expect(wrapper.text()).toContain('接口地址')
    // 模型目录为空：不展示任何前端预设模型
    expect(wrapper.findAll('input.model-id').length).toBe(0)
    const values = wrapper.findAll('input').map((input) => (input.element as HTMLInputElement).value)
    expect(values).toContain('https://dashscope.aliyuncs.com/compatible-mode/v1')

    // 0 模型不可保存
    const saveButton = wrapper.findAll('button').find((button) => button.text() === '保存')
    await saveButton!.trigger('click')
    expect(wrapper.text()).toContain('至少添加一个模型')

    // 点「添加模型」直接出现一条空白填写行
    const addModelButton = wrapper.findAll('button').find((button) => button.text() === '添加模型')
    await addModelButton!.trigger('click')
    const modelIds = wrapper.findAll('input.model-id').map((input) => (input.element as HTMLInputElement).value)
    expect(modelIds).toEqual([''])

    // 空行不可保存
    await saveButton!.trigger('click')
    expect(wrapper.text()).toContain('模型 1: 模型 ID 不能为空。')

    // 填写模型 ID 后可保存
    await wrapper.find('input.model-id').setValue('qwen3.8-max')
    await saveButton!.trigger('click')
    await flushPromises()
    expect(hoisted.saveAiProvider).toHaveBeenCalledTimes(1)
  })

  it('拖动模型行可调整顺序', async () => {
    const wrapper = mountEditor()
    const addModelButton = wrapper.findAll('button').find((button) => button.text() === '添加模型')
    await addModelButton!.trigger('click')
    await wrapper.findAll('input.model-id')[1].setValue('second-model')

    const rows = wrapper.findAll('.model-row')
    await rows[1].trigger('dragstart')
    await rows[0].trigger('drop')
    const modelIds = wrapper.findAll('input.model-id').map((input) => (input.element as HTMLInputElement).value)
    expect(modelIds).toEqual(['second-model', 'deepseek-chat'])
  })

  it('API 密钥输入框不显示占位说明文字', async () => {
    const wrapper = mountSection()
    await openAddDialog(wrapper)
    const selects = wrapper.findAll('select')
    await selects[1].setValue('qwen')
    await selects[1].trigger('change')
    const keyInput = wrapper.findAll('input').find((input) => input.attributes('type') === 'password')
    expect(keyInput).toBeTruthy()
    expect(keyInput!.attributes('placeholder')).toBeUndefined()
  })
})

describe('服务商编辑弹窗的 API 密钥', () => {
  it('已保存的密钥显示为掩码且不可查看，输入新密钥会覆盖', async () => {
    hoisted.mask = 'sk•••sk-12••••cdef'
    const wrapper = mountEditor()
    const keyInput = wrapper.find('.key-box input')
    expect((keyInput.element as HTMLInputElement).value).toBe('sk•••sk-12••••cdef')
    expect(wrapper.find('.key-toggle').exists()).toBe(false)
    expect(wrapper.text()).toContain('已保存')

    // 不改动直接保存：保留原来保存的密钥
    const saveButton = wrapper.findAll('button').find((button) => button.text() === '保存')
    await saveButton!.trigger('click')
    await flushPromises()
    expect(hoisted.saveAiProvider).toHaveBeenCalledTimes(1)
    expect(hoisted.saveAiProvider.mock.calls[0][1]).toEqual({ kind: 'keep' })

    // 点进输入框后掩码清空；输入新密钥才出现眼睛按钮，保存即覆盖
    await wrapper.find('.key-box input').trigger('focus')
    const afterFocus = wrapper.find('.key-box input')
    expect(afterFocus.attributes('type')).toBe('password')
    expect((afterFocus.element as HTMLInputElement).value).toBe('')
    await afterFocus.setValue('sk-new-key-123456')
    expect(wrapper.find('.key-toggle').exists()).toBe(true)
    await saveButton!.trigger('click')
    await flushPromises()
    expect(hoisted.saveAiProvider).toHaveBeenCalledTimes(2)
    expect(hoisted.saveAiProvider.mock.calls[1][1]).toEqual({ kind: 'set', value: 'sk-new-key-123456' })
  })
})
