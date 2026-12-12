import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { parseEnterpriseMember, type EnterpriseMember } from '../domain/member.js'

const tokenPattern = /^[A-Za-z0-9_-]{32,256}$/
const handoffPattern = /^[A-Za-z0-9_-]{20,128}$/

export interface SsoLoginOptions {
  /** The enterprise backend origin shown in the Desktop entry. */
  readonly backendUrl: string
  /** Optional explicit organization; otherwise the backend's single configured IdP is used. */
  readonly organizationId?: string
  /** Opens the identity provider in the system browser, never an embedded webview. */
  openBrowser(url: string): void | Promise<void>
  readonly request?: typeof fetch
  /** How long to wait for the browser callback. Defaults to five minutes. */
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

export interface SsoSession {
  readonly backendUrl: string
  readonly token: string
  readonly member: EnterpriseMember
}

/**
 * Runs the authorization-code login for a Desktop app. The admin server keeps the OIDC
 * client secret and verifies the id_token; the app only receives a one-time handoff on a
 * literal loopback redirect and exchanges it for a bearer session.
 */
export async function oidcDeviceLogin(options: SsoLoginOptions): Promise<SsoSession> {
  const backend = backendOrigin(options.backendUrl)
  const request = options.request ?? fetch
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 300_000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  signal.throwIfAborted()
  const listener = await callbackListener(signal)
  let token = ''
  try {
    const organizationId = options.organizationId ?? await discoverOrganization(request, backend, signal)
    const start = await request(`${backend}/api/auth/oidc/${encodeURIComponent(organizationId)}/start?${new URLSearchParams({ desktopRedirect: listener.redirect })}`,
      { redirect: 'manual', headers: { accept: 'text/html' }, signal })
    if (start.status !== 302 && start.status !== 303 && start.status !== 307) {
      throw new Error(start.status === 404 ? '企业后台未启用 SSO' : `企业 SSO 启动失败 (${start.status})`)
    }
    await options.openBrowser(browserTarget(start.headers.get('location') ?? ''))

    const handoff = await listener.received
    const exchange = await request(`${backend}/api/auth/oidc/${encodeURIComponent(organizationId)}/handoff`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ handoff }), redirect: 'error', signal,
    }).catch(() => { throw new Error('无法连接企业后台，请检查地址、证书和网络') })
    if (!exchange.ok) throw new Error(exchange.status === 401 ? 'SSO 登录回执无效或已过期，请重试' : `企业 SSO 登录失败 (${exchange.status})`)
    const result = await exchange.json() as { token?: unknown, member?: unknown }
    if (!result || typeof result.token !== 'string' || !tokenPattern.test(result.token)) throw new Error('企业登录响应无效')
    token = result.token
    const admitted = parseEnterpriseMember(result.member)
    if (admitted.organizationId !== organizationId) throw new Error('企业账号归属不一致')

    // The bearer session is the only trusted identity: re-check live membership before admitting.
    const verified = await request(`${backend}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal,
    }).catch(() => { throw new Error('无法核验企业账号，请检查后台连接') })
    if (!verified.ok) throw new Error('企业账号核验失败')
    const member = parseEnterpriseMember(await verified.json())
    if (member.id !== admitted.id || member.organizationId !== organizationId) throw new Error('企业账号归属不一致')
    if (member.mustChangePassword) throw new Error('请先在企业后台修改初始密码，再登录 Desktop')
    return Object.freeze({ backendUrl: backend, token, member })
  } catch (error) {
    if (token) await revoke(request, backend, token)
    throw error
  } finally {
    await listener.close()
  }
}

function backendOrigin(value: string): string {
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('企业地址必须使用 HTTPS；仅本机测试允许 HTTP')
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('请输入企业后台地址，不包含账号、令牌或页面路径')
  return url.origin
}

async function discoverOrganization(request: typeof fetch, backend: string, signal: AbortSignal): Promise<string> {
  const response = await request(`${backend}/api/auth/sso`, { headers: { accept: 'application/json' }, redirect: 'error', signal })
    .catch(() => { throw new Error('无法连接企业后台，请检查地址、证书和网络') })
  if (!response.ok) throw new Error('企业后台未启用 SSO')
  const status = await response.json() as { available?: unknown, organizationId?: unknown }
  if (!status || status.available !== true || typeof status.organizationId !== 'string' || !status.organizationId) {
    throw new Error('企业后台未配置单一 SSO 组织，请联系管理员')
  }
  return status.organizationId
}

/** Only an HTTPS IdP or a loopback HTTP development IdP may reach the system browser. */
function browserTarget(location: string): string {
  if (!location || location.length > 4096) throw new Error('企业后台返回了无效的 SSO 地址')
  const url = new URL(location)
  const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname)
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) throw new Error('SSO 地址必须使用 HTTPS')
  if (url.username || url.password || url.hash) throw new Error('SSO 地址包含不允许的内容')
  return url.toString()
}

interface CallbackListener {
  readonly redirect: string
  readonly received: Promise<string>
  close(): Promise<void>
}

function callbackListener(signal: AbortSignal): Promise<CallbackListener> {
  return new Promise((resolve, reject) => {
    let settle!: { resolve(value: string): void, reject(reason: Error): void }
    const received = new Promise<string>((accept, refuse) => { settle = { resolve: accept, reject: refuse } })
    void received.catch(() => undefined)
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method !== 'GET' || url.pathname !== '/callback'
        || [...url.searchParams.keys()].some(key => key !== 'handoff') || url.searchParams.getAll('handoff').length !== 1) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        response.end('无效的 SSO 回调。')
        return
      }
      const handoff = url.searchParams.get('handoff') ?? ''
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end('<!doctype html><meta charset="utf-8"><title>WorkDSH</title><p>SSO 登录已完成，请返回 WorkDSH。</p>')
      if (!handoffPattern.test(handoff)) settle.reject(new Error('SSO 登录回执无效，请重试'))
      else settle.resolve(handoff)
    })
    server.requestTimeout = 10_000
    server.headersTimeout = 10_000
    server.once('error', reject)
    const abort = () => { settle.reject(new Error('SSO 登录已取消或超时')); reject(new Error('SSO 登录已取消或超时')) }
    signal.addEventListener('abort', abort, { once: true })
    const close = async () => {
      signal.removeEventListener('abort', abort)
      server.closeAllConnections()
      await new Promise<void>(done => server.close(() => done()))
    }
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const { port } = server.address() as AddressInfo
      resolve({ redirect: `http://127.0.0.1:${port}/callback`, received, close })
    })
  })
}

async function revoke(request: typeof fetch, backend: string, token: string): Promise<void> {
  await request(`${backend}/api/auth/logout`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined)
}
