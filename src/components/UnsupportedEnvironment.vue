<script setup lang="ts">
import { MonitorX } from 'lucide-vue-next'
</script>

<template>
  <div class="unsupported">
    <div class="unsupported-card">
      <div class="unsupported-icon"><MonitorX :size="28" /></div>
      <h1>请在桌面端运行知题</h1>
      <p>知题的题库、原始试卷与 AI 设置都保存在本机，需要通过桌面端访问本地文件。</p>
      <p class="hint">请从电脑上的知题桌面版启动。</p>
    </div>
  </div>
</template>

<style scoped>
.unsupported {
  height: 100%;
  display: grid;
  place-items: center;
  padding: 32px;
  background: var(--bg, #f5f6fa);
}
.unsupported-card {
  max-width: 560px;
  padding: 32px 36px;
  border-radius: 16px;
  background: #fff;
  border: 1px solid #e5e8f0;
  box-shadow: 0 20px 50px rgba(22, 28, 45, 0.1);
}
.unsupported-icon {
  width: 52px;
  height: 52px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  background: #eef0ff;
  color: #4f46e5;
  margin-bottom: 16px;
}
h1 {
  margin: 0 0 10px;
  font-size: 20px;
}
p {
  margin: 0 0 14px;
  color: #5a6478;
  line-height: 1.7;
  font-size: 14px;
}
pre {
  margin: 0 0 14px;
  padding: 12px 16px;
  border-radius: 10px;
  background: #161c2d;
  color: #e5e8f0;
  font-size: 13px;
}
code {
  padding: 1px 5px;
  border-radius: 4px;
  background: #f1f3fa;
}
.hint {
  font-size: 12.5px;
  color: #8d96a8;
}
</style>
