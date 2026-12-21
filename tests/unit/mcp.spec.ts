import { describe, expect, it } from 'vitest'
import { MCP_TOOLS, buildInstallPrompt, type McpStatus } from '../../src/utils/mcp'

const status: McpStatus = {
  enabled: true,
  running: true,
  port: 39217,
  token: 'abcdef1234567890abcdef1234567890',
  endpoint: 'http://127.0.0.1:39217/mcp',
  error: ''
}

describe('MCP 安装提示词', () => {
  it('包含端点、令牌与全部工具名', () => {
    const prompt = buildInstallPrompt(status)
    expect(prompt).toContain('http://127.0.0.1:39217/mcp?token=abcdef1234567890abcdef1234567890')
    expect(prompt).toContain(status.token)
    for (const tool of MCP_TOOLS) {
      expect(prompt).toContain(tool.name)
    }
  })

  it('给出可直接粘贴的 mcpServers 配置', () => {
    const prompt = buildInstallPrompt(status)
    const json = prompt.slice(prompt.indexOf('```json') + 7, prompt.indexOf('```', prompt.indexOf('```json') + 7))
    const config = JSON.parse(json)
    expect(config.mcpServers.zhiti.type).toBe('http')
    expect(config.mcpServers.zhiti.headers.Authorization).toBe(`Bearer ${status.token}`)
  })

  it('写明格式与删除规则', () => {
    const prompt = buildInstallPrompt(status)
    expect(prompt).toContain('只接受 PDF 或图片')
    expect(prompt).toContain('不可恢复')
  })
})
