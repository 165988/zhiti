import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const hoisted = vi.hoisted(() => ({
  state: {
    settings: { ai: null as unknown },
    papers: [{ id: 1 }],
    questions: [{ id: 1 }, { id: 2 }],
    knowledge: [{ id: 1 }, { id: 2 }, { id: 3 }]
  },
  ui: { settingsOpen: true, helpOpen: false, settingsSection: 'models' as string },
  dbInfo: {
    dataDir: 'C:/zhiti-data',
    schemaVersion: 3,
    counts: { papers: 1, questions: 2, knowledge: 3 },
    size: { db: 1024, media: 2048, files: 4096, total: 7168 }
  }
}))

vi.mock('../../src/store', () => ({
  state: hoisted.state,
  ui: hoisted.ui,
  reloadStore: vi.fn(async () => {}),
  security: { keyStorage: 'none' },
  aiCredentialMask: () => null,
  aiKeyFor: () => '',
  aiModelLabel: () => '选择模型',
  aiRoute: () => null,
  saveAiProvider: vi.fn(async () => {}),
  removeAiProvider: vi.fn(async () => {}),
  selectAiModel: vi.fn(async () => {}),
  saveAiTemperature: vi.fn(async () => {})
}))

vi.mock('../../src/services/repository', () => ({
  repository: { mediaGc: vi.fn(async () => ({ removed: 0, bytes: 0 })), clearLibrary: vi.fn(async () => {}) }
}))

vi.mock('../../src/utils/storage', () => ({
  getDbInfo: vi.fn(async () => hoisted.dbInfo),
  getStorageState: vi.fn(async () => ({ dataDir: 'C:/zhiti-data' })),
  changeDataDir: vi.fn(),
  backupData: vi.fn(),
  openDataDir: vi.fn()
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }))

vi.mock('../../src/utils/mcp', () => ({
  MCP_TOOLS: [{ name: 'paper_list', summary: '列出全部试卷' }],
  buildInstallPrompt: () => '安装提示词',
  copyText: vi.fn(async () => true),
  getMcpStatus: vi.fn(async () => ({
    enabled: true,
    running: true,
    port: 39217,
    token: 'abcdef1234567890abcdef1234567890',
    endpoint: 'http://127.0.0.1:39217/mcp',
    error: ''
  })),
  setMcpEnabled: vi.fn(async () => ({
    enabled: false,
    running: false,
    port: 39217,
    token: 'abcdef1234567890abcdef1234567890',
    endpoint: 'http://127.0.0.1:39217/mcp',
    error: ''
  })),
  regenerateMcpToken: vi.fn()
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

import SettingsDialog from '../../src/components/settings/SettingsDialog.vue'
import { normalizeAiSettings } from '../../src/ai'

function mountSettings() {
  hoisted.state.settings = { ai: normalizeAiSettings(undefined) }
  return mount(SettingsDialog, { global: { stubs: { teleport: true } } })
}

describe('设置弹窗分区导航', () => {
  it('默认显示模型分区，左侧提供四个导航项', () => {
    const wrapper = mountSettings()
    const navLabels = wrapper.findAll('.nav-cell').map((item) => item.text())
    expect(navLabels).toEqual(['模型', '本地数据', 'MCP 使用说明', '关于'])
    expect(wrapper.findAll('.nav-cell')[0].classes()).toContain('active')
    expect(wrapper.text()).toContain('默认模型')
    expect(wrapper.text()).toContain('添加模型提供商')
    expect(wrapper.text()).toContain('还没有服务商')
  })

  it('切换到本地数据分区', async () => {
    const wrapper = mountSettings()
    await wrapper.findAll('.nav-cell')[1].trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('数据存放目录')
    expect(wrapper.text()).toContain('C:/zhiti-data')
    expect(wrapper.text()).not.toContain('添加模型提供商')
  })

  it('切换到 MCP 分区并显示端点与工具清单', async () => {
    const wrapper = mountSettings()
    await wrapper.findAll('.nav-cell')[2].trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('http://127.0.0.1:39217/mcp')
    expect(wrapper.text()).toContain('paper_list')
    expect(wrapper.text()).toContain('复制提示词')
  })

  it('切换到关于分区并显示版本信息', async () => {
    const wrapper = mountSettings()
    await wrapper.findAll('.nav-cell')[3].trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('应用标识')
    expect(wrapper.text()).toContain('com.studysi.zhiti')
    expect(wrapper.text()).toContain('模型配置提示')
  })
})
