import { describe, expect, it } from 'vitest'
import { createFakeRepository } from '../helpers/fakeRepository'
import type { Paper, Question } from '../../src/types'

const paper: Paper = {
  id: 0,
  title: '初三物理',
  year: 2024,
  subject: '物理',
  grade: '初三',
  created_at: '2026-01-01T00:00:00Z',
  page_count: 4,
  source_name: 'paper.pdf',
  source_type: 'pdf'
}

function question(overrides: Partial<Question> = {}): Question {
  return {
    id: 0,
    paper_id: 1,
    image_key: null,
    answer_image_key: null,
    image: 'data:image/jpeg;base64,AAAA',
    regions: [{ page: 1, x: 0.1, y: 0.1, w: 0.5, h: 0.2 }],
    text: '题干',
    answer: '答案',
    difficulty: 3,
    question_type: '计算题',
    created_at: '2026-01-01T00:00:00Z',
    order: 1,
    knowledge: ['力学'],
    analysis: '',
    has_content: false,
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '题干' }] }]
    },
    ...overrides
  }
}

describe('repository 契约（内存实现）', () => {
  it('保存试卷与题目后，列表只返回摘要且标记 has_content', async () => {
    const repo = createFakeRepository()
    const paperId = await repo.savePaper({ ...paper })
    const saved = await repo.saveQuestion(question({ paper_id: paperId }))
    expect(saved.id).toBeGreaterThan(0)
    expect(saved.image_key).toMatch(/\.jpg$/)

    const list = await repo.questions()
    expect(list).toHaveLength(1)
    expect(list[0].has_content).toBe(true)
    expect(list[0].image_key).toBe(saved.image_key)
    expect('image' in list[0]).toBe(false)
  })

  it('按需读取完整题目时能还原图片与题目文档', async () => {
    const repo = createFakeRepository()
    const paperId = await repo.savePaper({ ...paper })
    const saved = await repo.saveQuestion(question({ paper_id: paperId }))
    const full = await repo.question(saved.id)
    expect(full?.image).toBe('data:image/jpeg;base64,AAAA')
    expect(full?.content?.content?.[0].content?.[0].text).toBe('题干')
  })

  it('更新题目后摘要同步变化', async () => {
    const repo = createFakeRepository()
    const paperId = await repo.savePaper({ ...paper })
    const saved = await repo.saveQuestion(question({ paper_id: paperId }))
    const full = await repo.question(saved.id)
    await repo.saveQuestion({ ...full!, text: '新题干', has_content: false, content: undefined })
    const list = await repo.questions()
    expect(list[0].text).toBe('新题干')
    expect(list[0].has_content).toBe(false)
  })

  it('删除试卷时级联删除题目', async () => {
    const repo = createFakeRepository()
    const paperId = await repo.savePaper({ ...paper })
    await repo.saveQuestion(question({ paper_id: paperId }))
    await repo.removePaper(paperId)
    expect(await repo.questions()).toHaveLength(0)
    expect(await repo.papers()).toHaveLength(0)
  })

  it('保存并读取原始试卷字节', async () => {
    const repo = createFakeRepository()
    const paperId = await repo.savePaper({ ...paper })
    const data = new Uint8Array([1, 2, 3]).buffer
    await repo.saveSource(paperId, data)
    expect(new Uint8Array((await repo.readSource(paperId))!)).toEqual(new Uint8Array([1, 2, 3]))
    await repo.removeSource(paperId)
    expect(await repo.readSource(paperId)).toBeUndefined()
  })

  it('设置与设置项分别读写', async () => {
    const repo = createFakeRepository()
    await repo.saveSettings({
      ai: {
        providers: {
          deepseek: {
            id: 'deepseek',
            displayName: 'DeepSeek',
            api: 'openai-completions',
            baseURL: 'https://api.deepseek.com/v1',
            credentialRef: 'zhiti/ai/deepseek',
            models: [{ id: 'deepseek-chat', name: 'deepseek-chat', input: ['text'] }]
          }
        },
        defaultModel: { provider: 'deepseek', model: 'deepseek-chat' },
        temperature: 0.2
      }
    })
    expect((await repo.settings())?.ai.defaultModel).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    await repo.setSetting('export.prefs', { format: 'pdf' })
    expect(await repo.getSetting<{ format: string }>('export.prefs')).toEqual({ format: 'pdf' })
  })
})
