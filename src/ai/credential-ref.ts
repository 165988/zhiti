/**
 * 凭据引用与掩码：设置里只保存引用名，界面只展示掩码。
 * 与 DSH 的 CredentialRef 语义一致 —— 引用是稳定、可读的标识，不含明文。
 */

/** 服务商 id → 凭据引用名；服务商 id 创建后不可变，引用因此保持稳定。 */
export function credentialRefFor(providerId: string): string {
  return `zhiti/ai/${providerId}`
}

/**
 * 已保存密钥的掩码预览：保留第一个连字符/下划线之前的标识，以及前 5、后 4 个字符，
 * 但中间必须至少隐藏 8 个字符；否则整串显示为圆点（避免短密钥被还原）。
 */
export function maskApiKey(value: string): string {
  const key = value.trim()
  if (!key) return ''
  const dot = '•'
  const characters = [...key]
  const identifierEnd = key.search(/[-_]/)
  const identifier = identifierEnd > 0 ? characters.slice(0, identifierEnd).join('') : ''
  const hidden = characters.length - 5 - 4
  if (hidden < 8) return dot.repeat(Math.max(4, Math.min(characters.length, 16)))
  const head = characters.slice(0, 5).join('')
  const tail = characters.slice(-4).join('')
  return `${identifier ? `${identifier}${dot}${dot}${dot}` : ''}${head}${dot.repeat(4)}${tail}`
}
