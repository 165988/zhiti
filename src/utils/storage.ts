import { invoke } from '@tauri-apps/api/core'

export interface StorageState {
  dataDir: string
  defaultDir: string
  configured: boolean
  exists: boolean
  schemaVersion: number
  needsMigration: boolean
  legacyDetected: boolean
}

export interface MigrationReport {
  migrated: boolean
  papers: number
  questions: number
  knowledge: number
  settings: number
  media: number
  skipped: string[]
  backupDir: string | null
}

export interface StorageSize {
  db: number
  media: number
  files: number
  total: number
}

export interface DbInfo {
  dataDir: string
  schemaVersion: number
  counts: { papers: number; questions: number; knowledge: number }
  size: StorageSize
}

export function getStorageState(): Promise<StorageState> {
  return invoke<StorageState>('storage_state')
}

export function migrateData(): Promise<MigrationReport> {
  return invoke<MigrationReport>('storage_migrate')
}

export function changeDataDir(newDir: string): Promise<StorageState> {
  return invoke<StorageState>('storage_change_dir', { newDir })
}

export function getDbInfo(): Promise<DbInfo> {
  return invoke<DbInfo>('db_info')
}

export function backupData(destDir: string): Promise<string> {
  return invoke<string>('storage_backup', { destDir })
}

export function openDataDir(): Promise<void> {
  return invoke<void>('storage_open_dir')
}

export function exportWriteFile(path: string, dataBase64: string): Promise<void> {
  return invoke<void>('export_write_file', { path, dataBase64 })
}
