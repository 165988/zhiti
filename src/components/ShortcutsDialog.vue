<script setup lang="ts">
import AppModal from './AppModal.vue'
import { ui } from '../store'

const shortcuts: { keys: string[]; label: string }[] = [
  { keys: ['Ctrl', 'K'], label: '打开命令面板' },
  { keys: ['?'], label: '打开快捷键说明' },
  { keys: ['J', 'K'], label: '上下移动题目' },
  { keys: ['Enter'], label: '打开题目文档' },
  { keys: ['X'], label: '选择模式下加入/移出导出题目' },
  { keys: ['Ctrl', 'S'], label: '保存当前题目修改' },
  { keys: ['Esc'], label: '关闭弹窗 / 取消当前框选' },
  { keys: ['空格', '拖动'], label: '平移画布' },
  { keys: ['Ctrl', '滚轮'], label: '缩放画布' },
  { keys: ['PgUp', 'PgDn'], label: '翻页' }
]
</script>

<template>
  <AppModal v-if="ui.helpOpen" title="快捷键" :width="560" :z-index="1250" @close="ui.helpOpen = false">
    <div class="shortcut-list">
      <div v-for="item in shortcuts" :key="item.label" class="shortcut-row">
        <span class="shortcut-keys">
          <span v-for="key in item.keys" :key="key" class="kbd">{{ key }}</span>
        </span>
        <span class="shortcut-label">{{ item.label }}</span>
      </div>
    </div>
    <template #actions>
      <button class="btn btn-primary" @click="ui.helpOpen = false">知道了</button>
    </template>
  </AppModal>
</template>

<style scoped>
.shortcut-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.shortcut-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--surface-2);
}
.shortcut-keys {
  display: flex;
  gap: 4px;
  min-width: 112px;
}
.shortcut-label {
  font-size: 12.5px;
  color: var(--text-2);
}
</style>
