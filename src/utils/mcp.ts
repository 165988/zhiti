import { invoke } from '@tauri-apps/api/core'

export interface McpStatus {
  enabled: boolean
  running: boolean
  port: number
  token: string
  endpoint: string
  error: string
}

export interface McpToolInfo {
  name: string
  summary: string
}

export function getMcpStatus(): Promise<McpStatus> {
  return invoke<McpStatus>('mcp_status')
}

export function setMcpEnabled(enabled: boolean): Promise<McpStatus> {
  return invoke<McpStatus>('mcp_set_enabled', { enabled })
}

export function setMcpPort(port: number): Promise<McpStatus> {
  return invoke<McpStatus>('mcp_set_port', { port })
}

export function regenerateMcpToken(): Promise<McpStatus> {
  return invoke<McpStatus>('mcp_regenerate_token')
}

/** 界面上展示用的工具清单（与 Rust 侧保持一致） */
export const MCP_TOOLS: McpToolInfo[] = [
  { name: 'library_stats', summary: '题库概览：试卷数、题目数、知识点数' },
  { name: 'paper_list', summary: '列出全部试卷' },
  { name: 'paper_get', summary: '试卷详情 + 原始文件本机路径' },
  { name: 'paper_import', summary: '导入试卷（仅 PDF / 图片）' },
  { name: 'paper_delete', summary: '删除试卷及其题目' },
  { name: 'question_list', summary: '列出题目摘要' },
  { name: 'question_get', summary: '题目详情 + 题目原图本机路径' },
  { name: 'question_create', summary: '上传题目原图新建题目' },
  { name: 'question_update', summary: '修改题干、答案、题型、难度、知识点' },
  { name: 'question_set_content', summary: '写入识别出的题目文档（文字 / 公式 / 插图）' },
  { name: 'question_delete', summary: '删除题目' },
  { name: 'knowledge_list', summary: '列出知识点' },
  { name: 'knowledge_upsert', summary: '新增或更新知识点' }
]

/** 复制到剪贴板：优先剪贴板 API，失败回退到选区复制 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(area)
      return ok
    } catch {
      return false
    }
  }
}

/** 给 agent 的安装提示词：包含端点、令牌、配置片段与调用规则 */
export function buildInstallPrompt(status: McpStatus): string {
  const url = `${status.endpoint}?token=${status.token}`
  const config = JSON.stringify(
    {
      mcpServers: {
        zhiti: {
          type: 'http',
          url,
          headers: { Authorization: `Bearer ${status.token}` }
        }
      }
    },
    null,
    2
  )

  return [
    '请帮我安装并连接「知题」题库的 MCP 服务，之后所有试卷导入、切题、识别都由你完成。',
    '',
    '一、连接信息',
    `- MCP 端点（Streamable HTTP）：${url}`,
    `- 访问令牌：${status.token}`,
    '- 知题软件必须保持运行，服务只监听本机 127.0.0.1。',
    '',
    '二、配置片段（按你的客户端格式调整）',
    '```json',
    config,
    '```',
    '',
    '三、可用工具',
    ...MCP_TOOLS.map((tool) => `- ${tool.name}：${tool.summary}`),
    '',
    '四、调用规则',
    '1. 导入试卷用 paper_import，只接受 PDF 或图片（png/jpg/webp）；docx、pptx、txt 等其它格式先由你转换成 PDF 或图片再上传。',
    '2. 用 paper_get 拿到原始试卷的本机路径，自己读图、自己切题：把每道题裁成一张图片，再用 question_create 上传图片并填写 regions（归一化坐标 0~1，原点在页面左上角）。',
    '3. 题目内容由你自己识别，再用 question_set_content 写入：文字块行内公式写成 $...$，整行独立公式写成 $$...$$；插图用 image 类型单独上传。题干纯文本会由内容自动生成，不要另外传 text，题库列表与题目文档必须显示一致。',
    '4. 识别要忠实于原图：题号、选项、空格按原样保留，不要统一格式。',
    '5. paper_delete / question_delete 不可恢复，执行前请先向我确认。',
    '6. 装好后先调用 library_stats 确认连接成功。'
  ].join('\n')
}
