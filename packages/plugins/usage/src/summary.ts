export interface MemberUsage {
  readonly requests: number
  readonly tokens: number | null
  readonly unknownTokenRequests: number
  readonly quotaScope: 'MEMBER' | 'PROJECT' | 'ORGANIZATION' | null
  readonly tokenLimit: number | null
  readonly requestLimit: number | null
  readonly quotaRevision: number | null
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const limit = (value: unknown): value is number | null => value === null || count(value)

/** Unknown token metrics stay null; they are never reported as zero. */
export function parseMemberUsage(value: unknown): MemberUsage {
  if (!value || typeof value !== 'object') throw new Error('用量响应无效。')
  const row = value as Record<string, unknown>
  if (!count(row.requests) || !(row.tokens === null || count(row.tokens)) || !count(row.unknownTokenRequests)
    || !(row.quotaScope === null || ['MEMBER', 'PROJECT', 'ORGANIZATION'].includes(String(row.quotaScope)))
    || !limit(row.tokenLimit) || !limit(row.requestLimit) || !(row.quotaRevision === null || count(row.quotaRevision))) {
    throw new Error('用量响应无效。')
  }
  return Object.freeze({
    requests: row.requests,
    tokens: row.tokens,
    unknownTokenRequests: row.unknownTokenRequests,
    quotaScope: row.quotaScope as MemberUsage['quotaScope'],
    tokenLimit: row.tokenLimit,
    requestLimit: row.requestLimit,
    quotaRevision: row.quotaRevision,
  })
}

export function remaining(limitValue: number | null, used: number | null): number | null {
  return limitValue === null || used === null ? null : Math.max(0, limitValue - used)
}
