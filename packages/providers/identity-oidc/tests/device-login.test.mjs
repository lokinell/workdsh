import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { oidcDeviceLogin } from '../dist/services/device-login.js'

const token = 'T'.repeat(43)
const member = { id: 'member-a', organizationId: 'org-a', organizationName: 'Company A', displayName: 'A', email: 'a@company.test', role: 'MEMBER', mustChangePassword: false }

async function admin(overrides = {}) {
  const state = { start: 0, handoff: 0, me: 0, logout: 0, redirect: '', body: null, ...overrides }
  const server = createServer(async (request, response) => {
    const send = (value, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)) }
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.pathname === '/api/auth/sso') {
      if (state.sso === 'missing') return send({}, 404)
      return send(state.sso ?? { available: true, organizationId: 'org-a' })
    }
    if (url.pathname === '/api/auth/oidc/org-a/start') {
      state.start++
      state.redirect = url.searchParams.get('desktopRedirect') ?? ''
      if (state.startStatus) return send({}, state.startStatus)
      const location = state.location ?? 'https://idp.test/authorize?client_id=workdsh&state=s1&nonce=n1'
      response.writeHead(302, { location }); response.end(); return
    }
    if (url.pathname === '/api/auth/oidc/org-a/handoff' && request.method === 'POST') {
      state.handoff++
      const chunks = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      state.body = JSON.parse(Buffer.concat(chunks).toString())
      if (state.handoffStatus) return send({}, state.handoffStatus)
      return send({ token, member: state.member ?? member })
    }
    if (url.pathname === '/api/auth/me') {
      state.me++
      if (request.headers.authorization !== `Bearer ${token}`) return send({}, 401)
      if (state.meStatus) return send({}, state.meStatus)
      return send({ ...(state.meBody ?? member), unexpected: 'not-relayed' })
    }
    if (url.pathname === '/api/auth/logout') { state.logout++; return send({}) }
    send({}, 404)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { state, origin: `http://127.0.0.1:${server.address().port}`, close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) } }
}

async function login(origin, overrides = {}) {
  return oidcDeviceLogin({
    backendUrl: origin,
    openBrowser: async location => {
      const target = new URL(location)
      assert.equal(target.protocol, 'https:')
      // The browser is redirected back to the app's literal loopback listener.
      const state = overrides.state
      const response = await fetch(`${overrides.redirect ?? state.redirect}?handoff=${overrides.handoff ?? 'h'.repeat(43)}`)
      assert.equal(response.status, 200)
    },
    ...overrides,
  })
}

test('completes SSO on a literal loopback redirect and admits only the re-verified member', async () => {
  const a = await admin()
  try {
    const session = await login(a.origin, { state: a.state })
    assert.equal(session.backendUrl, a.origin)
    assert.equal(session.token, token)
    assert.deepEqual({ ...session.member }, { ...member })
    assert.match(a.state.redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    assert.deepEqual(a.state.body, { handoff: 'h'.repeat(43) })
    assert.equal(a.state.me, 1)
    assert.equal(a.state.logout, 0)
    assert.equal(JSON.stringify(session).includes('not-relayed'), false)
  } finally { await a.close() }
})

test('refuses a forged or expired handoff and never admits a token', async () => {
  for (const handoffStatus of [401, 400]) {
    const a = await admin({ handoffStatus })
    try {
      await assert.rejects(login(a.origin, { state: a.state }), /SSO 登录回执无效|登录失败/)
      assert.equal(a.state.me, 0)
    } finally { await a.close() }
  }
})

test('rejects a member from another organization and revokes the issued session', async () => {
  const a = await admin({ meBody: { ...member, organizationId: 'org-b' } })
  try {
    await assert.rejects(login(a.origin, { state: a.state }), /归属不一致/)
    assert.equal(a.state.logout, 1)
  } finally { await a.close() }
})

test('rejects a different member than the one the exchange admitted, and an invalid response shape', async () => {
  const a = await admin({ meBody: { ...member, id: 'member-b' } })
  try { await assert.rejects(login(a.origin, { state: a.state }), /归属不一致/) } finally { await a.close() }
  const b = await admin({ member: { ...member, role: 'SUPERUSER' } })
  try { await assert.rejects(login(b.origin, { state: b.state }), /无效的成员信息/) } finally { await b.close() }
})

test('refuses an http identity provider, non-loopback backends and missing SSO configuration', async () => {
  const insecure = await admin({ location: 'http://idp.example.test/authorize' })
  try { await assert.rejects(login(insecure.origin, { state: insecure.state, openBrowser: async () => { throw new Error('must not open') } }), /HTTPS/) } finally { await insecure.close() }
  await assert.rejects(oidcDeviceLogin({ backendUrl: 'http://company.example', openBrowser: () => {}, request: fetch }), /HTTPS/)
  const missing = await admin({ startStatus: 404 })
  try { await assert.rejects(login(missing.origin, { state: missing.state }), /未启用 SSO/) } finally { await missing.close() }
  const noOrg = await admin({ sso: { available: false } })
  try { await assert.rejects(login(noOrg.origin, { state: noOrg.state }), /单一 SSO 组织/) } finally { await noOrg.close() }
})

test('rejects a password-change gate and closes the loopback listener on timeout', async () => {
  const a = await admin({ meBody: { ...member, mustChangePassword: true } })
  try { await assert.rejects(login(a.origin, { state: a.state }), /修改初始密码/) } finally { await a.close() }
  const b = await admin()
  try {
    await assert.rejects(oidcDeviceLogin({ backendUrl: b.origin, timeoutMs: 250, openBrowser: () => {} }), /取消或超时/)
    assert.equal(b.state.me, 0)
  } finally { await b.close() }
})

test('feeds the verified SSO member into the identity-enterprise ActorContext contract', async () => {
  const { EnterpriseMemberIdentity } = await import('../../identity-enterprise/dist/member-identity.js')
  let current = { principalId: member.id, organizationId: member.organizationId, active: true, role: 'member' }
  const verify = async () => current
  const identity = await EnterpriseMemberIdentity.admit(verify)
  const actor = await identity.resolve({ sessionId: 'session-a' })
  assert.equal(actor.principalId, member.id)
  assert.equal(actor.organizationId, member.organizationId)
  assert.equal(identity.membership(member.organizationId, member.id)?.state, 'active')
  current = { ...current, organizationId: 'org-b' }
  await assert.rejects(identity.resolve(), /changed|expired/)
})
