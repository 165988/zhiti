import { beforeEach, describe, expect, it, vi } from 'vitest'

const { store, calls } = vi.hoisted(() => ({ store: new Map<string, string>(), calls: [] as string[] }))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    calls.push(command)
    if (command === 'secret_ai_key_get') return store.get('key') ?? null
    if (command === 'secret_ai_key_set') {
      store.set('key', String(args?.value))
      return null
    }
    if (command === 'secret_ai_key_delete') {
      store.delete('key')
      return null
    }
    throw new Error('unexpected command: ' + command)
  }
}))

import { credentialRefFor, maskApiKey } from '../../src/ai/credential-ref'
import { readCredentials, removeCredential, writeCredential } from '../../src/ai/credentials'

beforeEach(() => {
  store.clear()
  calls.length = 0
})

describe('凭据引用与掩码', () => {
  it('引用由服务商 id 稳定派生', () => {
    expect(credentialRefFor('deepseek')).toBe('zhiti/ai/deepseek')
    expect(credentialRefFor('my-gateway')).toBe('zhiti/ai/my-gateway')
  })

  it('够长的密钥保留标识与前五后四，中间至少隐藏八个字符', () => {
    expect(maskApiKey('sk-1234567890abcdef')).toBe('sk•••sk-12••••cdef')
  })

  it('短密钥整串显示为圆点', () => {
    expect(maskApiKey('sk-short')).toBe('••••••••')
    expect(maskApiKey('')).toBe('')
  })
})

describe('凭据存储', () => {
  it('按引用读写，互不影响', async () => {
    await writeCredential(credentialRefFor('deepseek'), 'sk-a')
    await writeCredential(credentialRefFor('qwen'), 'sk-b')
    expect(await readCredentials()).toEqual({ 'zhiti/ai/deepseek': 'sk-a', 'zhiti/ai/qwen': 'sk-b' })
  })

  it('删除一个引用不影响其他引用；清空后删除凭据条目', async () => {
    await writeCredential(credentialRefFor('deepseek'), 'sk-a')
    await writeCredential(credentialRefFor('qwen'), 'sk-b')
    await removeCredential(credentialRefFor('deepseek'))
    expect(await readCredentials()).toEqual({ 'zhiti/ai/qwen': 'sk-b' })
    await removeCredential(credentialRefFor('qwen'))
    expect(store.has('key')).toBe(false)
    expect(calls).toContain('secret_ai_key_delete')
  })

  it('写入空值等价于删除', async () => {
    await writeCredential(credentialRefFor('deepseek'), 'sk-a')
    await writeCredential(credentialRefFor('deepseek'), '  ')
    expect(await readCredentials()).toEqual({})
  })
})

describe('旧版凭据不做迁移', () => {
  it('旧版单个密钥字符串不被当成引用凭据暴露', async () => {
    store.set('key', 'sk-legacy')
    expect(await readCredentials()).toEqual({})
  })

  it('旧版按服务商名平铺的 map 不会被读取为引用凭据', async () => {
    store.set('key', JSON.stringify({ deepseek: 'sk-a', qwen: 'sk-b' }))
    expect(await readCredentials()).toEqual({})
  })

  it('损坏的 JSON 容错为空并可覆盖', async () => {
    store.set('key', '{broken')
    expect(await readCredentials()).toEqual({})
    await writeCredential(credentialRefFor('qwen'), 'sk-b')
    expect(JSON.parse(store.get('key') ?? '{}')).toEqual({ 'zhiti/ai/qwen': 'sk-b' })
  })
})
