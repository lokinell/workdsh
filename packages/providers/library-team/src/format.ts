export interface AssetSummary {
  readonly id: string
  readonly name: string
  readonly mediaType: string
  readonly size: number
  readonly sha256: string
  readonly revision: number
  readonly updatedAt: number
}

export function parseAssets(value: unknown): AssetSummary[] {
  if (!Array.isArray(value)) throw new Error('团队资料响应无效。')
  return value.map(row => {
    if (!row || typeof row !== 'object') throw new Error('团队资料响应无效。')
    const asset = row as Record<string, unknown>
    if (typeof asset.id !== 'string' || typeof asset.name !== 'string' || typeof asset.mediaType !== 'string'
      || typeof asset.size !== 'number' || !Number.isSafeInteger(asset.size) || asset.size < 0
      || typeof asset.sha256 !== 'string' || typeof asset.revision !== 'number'
      || typeof asset.updatedAt !== 'number' || !Number.isSafeInteger(asset.updatedAt)) {
      throw new Error('团队资料响应无效。')
    }
    return Object.freeze({ id: asset.id, name: asset.name, mediaType: asset.mediaType, size: asset.size,
      sha256: asset.sha256, revision: asset.revision, updatedAt: asset.updatedAt })
  })
}

export function fileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

export interface AssetRevision {
  readonly revision: number
  readonly mediaType: string
  readonly size: number
  readonly sha256: string
  readonly createdBy: string
  readonly createdAt: number
}

export function parseRevisions(value: unknown): AssetRevision[] {
  if (!Array.isArray(value)) throw new Error('团队资料历史响应无效。')
  return value.map(row => {
    if (!row || typeof row !== 'object') throw new Error('团队资料历史响应无效。')
    const revision = row as Record<string, unknown>
    if (typeof revision.revision !== 'number' || !Number.isSafeInteger(revision.revision) || revision.revision < 1
      || typeof revision.mediaType !== 'string' || typeof revision.size !== 'number' || revision.size < 0
      || typeof revision.sha256 !== 'string' || typeof revision.createdBy !== 'string'
      || typeof revision.createdAt !== 'number' || !Number.isSafeInteger(revision.createdAt)) {
      throw new Error('团队资料历史响应无效。')
    }
    return Object.freeze({ revision: revision.revision, mediaType: revision.mediaType, size: revision.size,
      sha256: revision.sha256, createdBy: revision.createdBy, createdAt: revision.createdAt })
  })
}
