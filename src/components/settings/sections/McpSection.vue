<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Copy, Eye, EyeOff, Loader2, RefreshCw } from 'lucide-vue-next'
import AppModal from '../../AppModal.vue'
import {
  MCP_TOOLS,
  buildInstallPrompt,
  copyText,
  getMcpStatus,
  regenerateMcpToken,
  setMcpEnabled,
  type McpStatus
} from '../../../utils/mcp'
import { toast } from '../../../composables/toast'

/** 设置弹窗「MCP 使用说明」分区：服务开关、端点与令牌、安装提示词、工具清单。 */

const status = ref<McpStatus | null>(null)
const loading = ref(false)
const busy = ref(false)
const showToken = ref(false)
const confirmReset = ref(false)

const endpoint = computed(() => status.value?.endpoint ?? '—')
const maskedToken = computed(() => {
  const token = status.value?.token ?? ''
  if (!token) return '—'
  return showToken.value ? token : `${token.slice(0, 6)}••••••••${token.slice(-4)}`
})
const stateText = computed(() => {
  if (!status.value) return '读取中…'
  if (!status.value.enabled) return '已停用'
  return status.value.running ? '运行中' : '未启动'
})

async function load(): Promise<void> {
  loading.value = true
  try {
    status.value = await getMcpStatus()
  } catch (error) {
    toast('读取 MCP 状态失败：' + ((error as Error).message || '未知错误'), 'error', 4200)
  } finally {
    loading.value = false
  }
}

async function toggle(): Promise<void> {
  if (!status.value) return
  busy.value = true
  try {
    status.value = await setMcpEnabled(!status.value.enabled)
    toast(status.value.enabled ? 'MCP 服务已启用' : 'MCP 服务已停用', 'success', 2600)
  } catch (error) {
    toast('切换失败：' + ((error as Error).message || '未知错误'), 'error', 4200)
  } finally {
    busy.value = false
  }
}

async function copyPrompt(): Promise<void> {
  if (!status.value) return
  const ok = await copyText(buildInstallPrompt(status.value))
  toast(ok ? '安装提示词已复制，粘贴给你的 agent 即可' : '复制失败，请手动选择文本', ok ? 'success' : 'error', 3200)
}

async function copyToken(): Promise<void> {
  if (!status.value) return
  const ok = await copyText(status.value.token)
  toast(ok ? '令牌已复制' : '复制失败', ok ? 'success' : 'error', 2400)
}

async function resetToken(): Promise<void> {
  busy.value = true
  try {
    status.value = await regenerateMcpToken()
    confirmReset.value = false
    toast('令牌已重置，已连接的 agent 需要重新配置', 'success', 3600)
  } catch (error) {
    toast('重置失败：' + ((error as Error).message || '未知错误'), 'error', 4200)
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="section">
    <p class="hint">
      开启后，你的 agent 可以直接读写本机题库：导入试卷、切题、写入识别结果。识别由 agent 自己完成，知题只负责落盘。
    </p>

    <div class="row">
      <div class="row-main">
        <div class="row-title">MCP 服务</div>
        <div class="hint">仅监听本机 127.0.0.1，需保持知题运行</div>
      </div>
      <div class="row-actions">
        <span class="state" :class="{ on: status?.running }">{{ stateText }}</span>
        <button class="btn btn-sm" :disabled="busy || loading" @click="toggle">
          <Loader2 v-if="busy" :size="13" class="spin" />
          {{ status?.enabled ? '停用' : '启用' }}
        </button>
      </div>
    </div>
    <div v-if="status?.error" class="error-line">{{ status.error }}</div>

    <div class="row">
      <div class="row-main">
        <div class="row-title">端点与令牌</div>
        <div class="hint">把端点和令牌交给你的 agent</div>
      </div>
      <div class="row-actions">
        <button class="btn btn-sm" @click="copyToken"><Copy :size="13" /> 复制令牌</button>
        <button class="btn btn-sm" @click="showToken = !showToken">
          <EyeOff v-if="showToken" :size="13" />
          <Eye v-else :size="13" />
          {{ showToken ? '隐藏' : '显示' }}
        </button>
        <button class="btn btn-sm" @click="confirmReset = true"><RefreshCw :size="13" /> 重置令牌</button>
      </div>
    </div>
    <div class="dir-box">
      <div>端点：{{ endpoint }}</div>
      <div>令牌：{{ maskedToken }}</div>
    </div>

    <div class="row">
      <div class="row-main">
        <div class="row-title">安装提示词</div>
        <div class="hint">复制后粘贴给你的 agent，它会自行完成安装与连接</div>
      </div>
      <div class="row-actions">
        <button class="btn btn-primary btn-sm" :disabled="!status" @click="copyPrompt">
          <Copy :size="13" /> 复制提示词
        </button>
      </div>
    </div>

    <div class="tools-block">
      <div class="row-title">可用工具</div>
      <div class="tools">
        <div v-for="tool in MCP_TOOLS" :key="tool.name" class="tool-row">
          <span class="tool-name">{{ tool.name }}</span>
          <span class="tool-summary">{{ tool.summary }}</span>
        </div>
      </div>
    </div>

    <div class="tips-block">
      <div class="row-title">注意事项</div>
      <ul class="tips">
        <li>只接受 PDF 与图片，其它格式由 agent 自行转换后上传。</li>
        <li>agent 可以删除试卷与题目，操作不可恢复，建议定期在「本地数据」导出备份。</li>
        <li>重置令牌后，已连接的 agent 需要重新配置。</li>
      </ul>
    </div>

    <AppModal v-if="confirmReset" title="重置访问令牌？" :z-index="1100" @close="confirmReset = false">
      <template #description>已连接的 agent 会立即失效。</template>
      <div class="hint">重置后需要重新复制安装提示词给 agent。</div>
      <template #actions>
        <button class="btn" :disabled="busy" @click="confirmReset = false">取消</button>
        <button class="btn btn-danger" :disabled="busy" @click="resetToken">
          <Loader2 v-if="busy" :size="14" class="spin" />
          确认重置
        </button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.section {
  display: flex;
  flex-direction: column;
}

.hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--zt-label-tertiary);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-top: var(--zt-hairline) solid var(--zt-border-l2);
}

.row:first-of-type {
  margin-top: 12px;
}

.row-main {
  min-width: 0;
}

.row-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--zt-label-primary);
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.state {
  font-size: 12px;
  color: var(--zt-label-tertiary);
}

.state.on {
  color: var(--zt-state-success);
}

.error-line {
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--zt-state-danger-label, var(--zt-label-secondary));
}

.dir-box {
  margin-bottom: 12px;
  padding: 9px 11px;
  border: var(--zt-hairline) solid var(--zt-border-l3);
  background: var(--zt-bg-module-platform);
  border-radius: var(--zt-radius-sm);
  font-family: var(--zt-font-code);
  font-size: 11.5px;
  color: var(--zt-label-secondary);
  line-height: 1.8;
  word-break: break-all;
}

.tools-block {
  padding: 12px 0;
  border-top: var(--zt-hairline) solid var(--zt-border-l2);
}

.tools {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tool-row {
  display: flex;
  gap: 10px;
  font-size: 12px;
  line-height: 1.6;
}

.tool-name {
  flex: none;
  width: 168px;
  font-family: var(--zt-font-code);
  color: var(--zt-label-primary);
}

.tool-summary {
  min-width: 0;
  color: var(--zt-label-tertiary);
}

.tips-block {
  padding-top: 12px;
  border-top: var(--zt-hairline) solid var(--zt-border-l2);
}

.tips {
  margin: 8px 0 0;
  padding-left: 18px;
  color: var(--zt-label-secondary);
  font-size: 12.5px;
  line-height: 1.9;
}

.spin {
  animation: spin 0.8s linear infinite;
}
</style>
