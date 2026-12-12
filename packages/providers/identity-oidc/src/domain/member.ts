export type EnterpriseMemberRole = 'OWNER' | 'ADMIN' | 'MEMBER'

/** Member information the enterprise backend verified; never assembled from client input. */
export interface EnterpriseMember {
  readonly id: string
  readonly organizationId: string
  readonly organizationName: string
  readonly displayName: string
  readonly email: string
  readonly role: EnterpriseMemberRole
  readonly mustChangePassword: boolean
}

/** Strict parse of a backend member response. Unknown fields are not relayed. */
export function parseEnterpriseMember(value: unknown): EnterpriseMember {
  if (!value || typeof value !== 'object') throw new Error('企业后台返回了无效的成员信息')
  const member = value as Record<string, unknown>
  const text = ['id', 'organizationId', 'organizationName', 'displayName', 'email', 'role'] as const
  if (text.some(key => typeof member[key] !== 'string' || !(member[key] as string).length)
    || typeof member.mustChangePassword !== 'boolean'
    || !['OWNER', 'ADMIN', 'MEMBER'].includes(String(member.role))) {
    throw new Error('企业后台返回了无效的成员信息')
  }
  return Object.freeze({
    id: member.id as string,
    organizationId: member.organizationId as string,
    organizationName: member.organizationName as string,
    displayName: member.displayName as string,
    email: member.email as string,
    role: member.role as EnterpriseMemberRole,
    mustChangePassword: member.mustChangePassword,
  })
}
