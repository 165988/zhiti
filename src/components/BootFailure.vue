<script setup lang="ts">
import { ref } from 'vue'
import { AlertTriangle, RotateCw } from 'lucide-vue-next'

defineProps<{ detail?: string }>()

const showDetail = ref(true)

function reload(): void {
  location.reload()
}
</script>

<template>
  <div class="boot-failure">
    <div class="boot-failure-card">
      <div class="boot-failure-icon"><AlertTriangle :size="26" /></div>
      <h1>页面加载失败</h1>
      <p>页面没有加载完成。请先关闭知题再重新打开；如果还是不行，可以清理一下应用缓存后再试。</p>
      <pre v-if="detail && showDetail" class="boot-failure-detail">{{ detail }}</pre>
      <div class="boot-failure-actions">
        <button class="btn btn-primary" @click="reload"><RotateCw :size="14" /> 重新加载</button>
        <button class="btn" @click="showDetail = false">隐藏详情</button>
      </div>
      <p class="hint">如果问题一直出现，请联系技术支持，并附上下面的错误详情。</p>
    </div>
  </div>
</template>

<style scoped>
.boot-failure {
  height: 100%;
  display: grid;
  place-items: center;
  padding: 32px;
  background: var(--bg, #f5f6fa);
}
.boot-failure-card {
  width: min(600px, 100%);
  padding: 30px 34px;
  border-radius: 16px;
  border: 1px solid #e5e8f0;
  background: #fff;
  box-shadow: 0 20px 50px rgba(22, 28, 45, 0.1);
}
.boot-failure-icon {
  width: 50px;
  height: 50px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  background: #fdf5e7;
  color: #d97706;
  margin-bottom: 14px;
}
h1 {
  margin: 0 0 8px;
  font-size: 19px;
}
p {
  margin: 0 0 12px;
  color: #5a6478;
  line-height: 1.7;
  font-size: 13.5px;
}
.boot-failure-detail {
  max-height: 140px;
  overflow: auto;
  margin: 0 0 14px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #161c2d;
  color: #e5e8f0;
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-word;
}
.boot-failure-actions {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}
code {
  padding: 1px 5px;
  border-radius: 4px;
  background: #f1f3fa;
}
</style>
