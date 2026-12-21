import { invoke } from '@tauri-apps/api/core'

/**
 * 凭据存储：系统凭据管理器里放一个条目，条目内容是 `引用 → 明文密钥` 的 JSON map。
 *
 * 设置只保存 `credentialRef`，明文永远不进入设置表。旧版按服务商名平铺的 map
 * 与单密钥字符串不再迁移：读取时一律忽略，用户重新填写后按引用名覆盖写入。
 */

type CredentialMap = Record<string, string>

const REF_PREFIX = 'zhiti/ai/'

async function readRaw(): Promise<string | null> {
  return invoke<string | null>('secret_ai_key_get')
}

/**
 * 解析凭据条目。
 *
 * 只有 JSON map 才是当前格式；旧版单个密钥字符串等数据视为空，不做迁移，
 * 下一次写入会把它整条覆盖成引用 map。
 */
function parseMap(raw: string | null): CredentialMap {
  if (!raw) return {}
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return {}
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const map: CredentialMap = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value) map[key] = value
    }
    return map
  } catch {
    // 损坏的 JSON 视为空 map，下次写入时覆盖
    return {}
  }
}

async function writeMap(map: CredentialMap): Promise<void> {
  const entries = Object.entries(map).filter(([, value]) => !!value)
  if (!entries.length) {
    // Rust 侧 set 拒绝空串：map 清空时直接删除凭据条目
    await invoke<void>('secret_ai_key_delete')
    return
  }
  await invoke<void>('secret_ai_key_set', { value: JSON.stringify(Object.fromEntries(entries)) })
}

/** 读取全部已存凭据（引用 → 明文）；仅供应用内部使用。 */
export async function readCredentials(): Promise<CredentialMap> {
  const map = parseMap(await readRaw())
  return Object.fromEntries(Object.entries(map).filter(([key]) => key.startsWith(REF_PREFIX)))
}

/** 写入/替换一个引用下的密钥。 */
export async function writeCredential(ref: string, value: string): Promise<void> {
  const key = value.trim()
  if (!key) {
    await removeCredential(ref)
    return
  }
  const map = parseMap(await readRaw())
  map[ref] = key
  await writeMap(map)
}

/** 删除一个引用的密钥；不存在时也视为成功（幂等）。 */
export async function removeCredential(ref: string): Promise<void> {
  const map = parseMap(await readRaw())
  if (!(ref in map)) return
  delete map[ref]
  await writeMap(map)
}
