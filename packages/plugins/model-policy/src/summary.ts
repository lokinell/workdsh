export interface ModelPolicyView {
  readonly enforced: boolean
  readonly allowedModels: readonly string[]
  readonly revision: number
}

/** An unenforced policy is reported as unmanaged, never as a managed allow-list. */
export function parseModelPolicy(value: unknown): ModelPolicyView {
  if (!value || typeof value !== 'object') throw new Error('模型策略响应无效。')
  const row = value as Record<string, unknown>
  if (typeof row.enforced !== 'boolean' || !Array.isArray(row.allowedModels)
    || row.allowedModels.length > 200 || row.allowedModels.some(model => typeof model !== 'string' || !model || model.length > 128)
    || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 0) {
    throw new Error('模型策略响应无效。')
  }
  if (row.enforced && row.allowedModels.length === 0) throw new Error('模型策略响应无效。')
  return Object.freeze({ enforced: row.enforced, allowedModels: Object.freeze([...row.allowedModels]), revision: row.revision })
}
