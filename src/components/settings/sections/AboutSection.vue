<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ui } from '../../../store'
import { getDbInfo, type DbInfo } from '../../../utils/storage'
import { APP_VERSION } from '../../../constants'

/** 设置弹窗「关于」分区：版本信息与模型配置提示。 */

const dbInfo = ref<DbInfo | null>(null)

onMounted(async () => {
  try {
    dbInfo.value = await getDbInfo()
  } catch {
    dbInfo.value = null
  }
})
</script>

<template>
  <div class="section">
    <div class="about-row">
      <span>版本</span><strong>{{ APP_VERSION }}</strong>
    </div>
    <div class="about-row">
      <span>数据版本</span><strong>v{{ dbInfo?.schemaVersion ?? '—' }}</strong>
    </div>
    <div class="about-row"><span>应用标识</span><strong>com.studysi.zhiti</strong></div>
    <div class="about-row"><span>模型接入</span><strong>OpenAI 兼容接口</strong></div>

    <div class="row">
      <div class="row-main">
        <div class="row-title">快捷键</div>
      </div>
      <button class="btn btn-sm" @click="ui.helpOpen = true">查看快捷键</button>
    </div>

    <div class="tips-block">
      <div class="row-title">模型配置提示</div>
      <ul class="tips">
        <li>识别题目需模型支持图片输入。</li>
        <li>密钥仅保存在本机，保存后无法查看，只能覆盖。</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.section {
  display: flex;
  flex-direction: column;
}

.about-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 0;
  font-size: 13px;
  color: var(--zt-label-tertiary);
  border-bottom: var(--zt-hairline) solid var(--zt-border-l2);
}

.about-row:first-child {
  border-top: var(--zt-hairline) solid var(--zt-border-l2);
}

.about-row strong {
  color: var(--zt-label-primary);
  font-weight: 500;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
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

.hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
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
</style>
