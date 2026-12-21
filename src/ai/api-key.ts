/**
 * API 密钥的清洗与合法性检查。
 *
 * 与 DSH `dsh-llm/api-key.ts` 同一套判断：HTTP 头只能承载可打印 ASCII，
 * 中文、全角符号与换行都会让 fetch 直接抛错；在发请求前给出中文提示，
 * 比把浏览器英文异常暴露给用户更有用。
 */

/** 去掉复制粘贴常见的零宽字符、BOM 与所有空白（密钥本身是连续 token）。 */
export function sanitizeApiKey(raw: string): string {
  return raw.replace(/[\u200B-\u200D\uFEFF\u00AD\u2060]/g, '').replace(/\s+/g, '')
}

/** 密钥合法性检查；返回 null 表示可用。 */
export function apiKeyIssue(key: string): string | null {
  if (!key) return '请填写 API 密钥。'
  if (/[^!-~]/.test(key)) {
    return 'API 密钥含非法字符，请重新复制。'
  }
  return null
}
