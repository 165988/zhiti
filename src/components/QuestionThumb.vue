<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { repository } from '../services/repository'
import { peekQuestion } from '../store'
import { compressImage } from '../utils/image'
import type { QuestionSummary } from '../types'

/** 缩略图缓存：列表只展示小图，降采样后长期持有，避免反复解码全尺寸原图 */
const thumbCache = new Map<string, string>()
const THUMB_LIMIT = 240
const THUMB_WIDTH = 320

function rememberThumb(key: string, url: string): void {
  thumbCache.delete(key)
  thumbCache.set(key, url)
  while (thumbCache.size > THUMB_LIMIT) {
    const oldest = thumbCache.keys().next().value
    if (oldest === undefined) break
    thumbCache.delete(oldest)
  }
}

const props = withDefaults(
  defineProps<{
    question: Pick<QuestionSummary, 'id' | 'image_key'>
    alt?: string
  }>(),
  { alt: '题目图片' }
)

const src = ref('')
let token = 0

async function load(): Promise<void> {
  const cacheKey = props.question.image_key || `q:${props.question.id}`
  const thumb = thumbCache.get(cacheKey)
  if (thumb) {
    src.value = thumb
    return
  }
  const current = ++token
  try {
    const cached = peekQuestion(props.question.id)?.image
    const url = cached || (props.question.image_key ? await repository.mediaDataUrl(props.question.image_key) : '')
    if (current !== token) return
    if (!url) {
      src.value = ''
      return
    }
    const small = await compressImage(url, THUMB_WIDTH, 0.8).catch(() => url)
    if (current !== token) return
    rememberThumb(cacheKey, small)
    src.value = small
  } catch {
    if (current === token) src.value = ''
  }
}

onMounted(load)
watch(
  () => [props.question.id, props.question.image_key],
  () => {
    token += 1
    void load()
  }
)
</script>

<template>
  <img v-if="src" class="question-thumb" :src="src" :alt="alt" loading="lazy" draggable="false" />
  <div v-else class="question-thumb question-thumb--empty" />
</template>

<style scoped>
.question-thumb {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: contain;
  object-position: center;
  background: #f8fafc;
}
.question-thumb--empty {
  background: linear-gradient(135deg, #f8fafc 0%, #eef2f7 100%);
}
</style>
