<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Copy, Plug, Sparkles } from 'lucide-vue-next'
import AppModal from './AppModal.vue'
import { repository } from '../services/repository'
import { buildInstallPrompt, copyText, getMcpStatus, type McpStatus } from '../utils/mcp'
import { toast } from '../composables/toast'
import { ui } from '../store'

/** 首次启动的新手引导：两种使用方式二选一。 */

const ONBOARDING_KEY = 'onboarding.done'

const emit = defineEmits<{ done: [] }>()

const status = ref<McpStatus | null>(null)
const confirmSkip = ref(false)

async function finish(): Promise<void> {
  try {
    await repository.setSetting(ONBOARDING_KEY, true)
  } catch {
    // 写不进去也不再拦用户：下次启动最多再弹一次
  }
  emit('done')
}

async function copyPrompt(): Promise<void> {
  if (!status.value) {
    toast('MCP 服务尚未就绪，请稍后重试', 'warning', 3200)
    return
  }
  const ok = await copyText(buildInstallPrompt(status.value))
  toast(
    ok ? '安装提示词已复制，粘贴给你的 agent 即可' : '复制失败，请到设置「MCP 使用说明」里复制',
    ok ? 'success' : 'error',
    3600
  )
}

async function openSettings(section: 'models' | 'mcp'): Promise<void> {
  ui.settingsSection = section
  ui.settingsOpen = true
  await finish()
}

onMounted(async () => {
  try {
    status.value = await getMcpStatus()
  } catch {
    status.value = null
  }
})
</script>

<template>
  <AppModal title="欢迎使用知题" :width="760" :z-index="1200" @close="confirmSkip = true">
    <template #description>选择一种使用方式，随时可以在设置里调整。</template>

    <div class="cards">
      <div class="card">
        <div class="card-icon"><Plug :size="18" /></div>
        <div class="card-title">交给你的 agent</div>
        <div class="card-text">
          复制 MCP 安装提示词到你的 agent，让它安装。之后导入试卷、切题、识别、落盘全部由 agent 完成。
        </div>
        <div class="card-actions">
          <button class="btn btn-primary btn-sm" @click="copyPrompt"><Copy :size="13" /> 复制安装提示词</button>
          <button class="btn btn-sm" @click="openSettings('mcp')">查看使用说明</button>
        </div>
      </div>

      <div class="card">
        <div class="card-icon"><Sparkles :size="18" /></div>
        <div class="card-title">添加模型厂商</div>
        <div class="card-text">配置你自己的模型接口与密钥，在知题里手动框选切题，由知题调用模型识别题目与答案。</div>
        <div class="card-actions">
          <button class="btn btn-primary btn-sm" @click="openSettings('models')">添加模型厂商</button>
        </div>
      </div>
    </div>

    <template #actions>
      <button class="btn" @click="confirmSkip = true">跳过</button>
    </template>
  </AppModal>

  <AppModal v-if="confirmSkip" title="跳过新手引导？" :z-index="1300" @close="confirmSkip = false">
    <template #description>后续可在设置中查看。</template>
    <div class="hint">MCP 安装提示词与模型厂商配置都在「设置」里，随时可以打开。</div>
    <template #actions>
      <button class="btn" @click="confirmSkip = false">返回</button>
      <button class="btn btn-primary" @click="finish">确认跳过</button>
    </template>
  </AppModal>
</template>

<style scoped>
.cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px;
  border: var(--zt-hairline) solid var(--zt-border-l3);
  border-radius: var(--zt-radius-md);
  background: var(--zt-bg-module-platform);
}

.card-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--zt-radius-sm);
  background: var(--zt-bg-layer-2);
  color: var(--accent);
}

.card-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--zt-label-primary);
}

.card-text {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--zt-label-secondary);
}

.card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: auto;
  padding-top: 4px;
}

.hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--zt-label-tertiary);
}

@media (max-width: 767px) {
  .cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
