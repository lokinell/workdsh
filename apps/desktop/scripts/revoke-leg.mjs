import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, createWriteStream, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
const require = createRequire(new URL('../../web/package.json', import.meta.url))
const { chromium } = require('@playwright/test')
const directory = mkdtempSync('/private/tmp/workdsh-revocation-')
const app = process.env.WORKDSH_TEST_APP
const home = process.env.WORKDSH_TEST_USER_DATA ?? join(directory, 'user-data')
const backend = process.env.WORKDSH_TEST_BACKEND
const accounts = JSON.parse(readFileSync(process.env.WORKDSH_TEST_ACCOUNTS, 'utf8'))
const report = { app, home, directory, backend, checks: {} }
const env = { ...process.env, WORKDSH_DESKTOP_USER_DATA: home }
for (const key of Object.keys(env)) if (/KEY|SECRET|TOKEN|PASSWORD|^DSH_|^NODE_OPTIONS$|^NODE_PATH$/.test(key)) delete env[key]
const log = createWriteStream(join(directory, 'application.log'))
let child = spawn(join(app, 'Contents/MacOS/WorkDSH'), ['--remote-debugging-port=19531', '--remote-debugging-address=127.0.0.1', '--lang=zh-CN'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
child.stdout.pipe(log); child.stderr.pipe(log)
const dismiss = async p => { await p.waitForTimeout(2000); let clean = 0; for (let i = 0; i < 40 && clean < 2; i++) { if (!await p.locator('[role=presentation]').count()) { clean++; await p.waitForTimeout(600); continue } clean = 0; const b = p.locator('[role=presentation]').last().getByRole('button', { name: /^(继续|关闭|知道了|确定|我已知晓)$/ }); if (await b.count()) { try { await b.last().click({ timeout: 4000 }) } catch {} } else { await p.keyboard.press('Escape').catch(() => {}) } await p.waitForTimeout(600) } }
let browser
const waitPage = async (test, timeout = 30000) => { const until = Date.now() + timeout; while (Date.now() < until) { for (const p of browser.contexts().flatMap(c => c.pages())) { try { if (!p.isClosed() && await test(p)) return p } catch {} } await new Promise(r => setTimeout(r, 400)) } throw new Error('page wait timeout') }
try {
  for (let pass = 0; pass < 100; pass++) { try { browser = await chromium.connectOverCDP('http://127.0.0.1:19531'); break } catch { await new Promise(r => setTimeout(r, 200)) } }
  const entry = await waitPage(p => p.getByRole('heading', { name: '选择使用方式' }).count(), 60000)
  if (await entry.locator('#portal').count()) await entry.locator('#portal').fill(backend)
  report.checks.enterpriseLoginEnabled = await entry.getByRole('button', { name: '企业登录', exact: true }).isEnabled()
  await entry.getByRole('button', { name: '企业登录', exact: true }).click({ noWaitAfter: true })
  const login = await waitPage(p => p.locator('#account').count(), 30000)
  report.checks.loginPageOpened = true
  await login.locator('#account').fill(accounts.members[0].email)
  await login.locator('#password').fill(accounts.members[0].password)
  await login.getByRole('button', { name: '登录并在本机运行' }).click({ noWaitAfter: true })
  const page = await waitPage(p => /^http:\/\/127\.0\.0\.1:/.test(p.url()) && p.getByText('新会话', { exact: true }).count(), 180000)
  await dismiss(page)
  report.checks.enterpriseSessionOpened = true
  report.pageOrigin = new URL(page.url()).origin
  const me = await page.evaluate(async (base) => { const r = await fetch(base + '/api/auth/me', { credentials: 'include' }); return { status: r.status, body: await r.text() } }, report.pageOrigin)
  report.checks.meBeforeRevoke = me.status
  report.checks.member = JSON.parse(me.body).email
  report.checks.meBody = JSON.parse(me.body)
  const bridge = (base, endpoint) => page.evaluate(async ([base, endpoint]) => { try { const r = await fetch(base + '/api/workdsh-collaboration', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint }) }); return { status: r.status, body: (await r.text()).slice(0, 200) } } catch (e) { return { status: 'ERR ' + e.message, body: '' } } }, [base, endpoint])
  const colleaguesBefore = await bridge(report.pageOrigin, 'colleagues')
  report.checks.colleaguesBeforeRevoke = colleaguesBefore.status
  report.checks.colleaguesBeforeBody = colleaguesBefore.body
  const admin = await fetch(backend + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.WORKDSH_TEST_ADMIN_EMAIL, password: process.env.WORKDSH_TEST_ADMIN_PASSWORD }) })
  const adminToken = (await admin.json()).token
  const users = await fetch(backend + '/api/admin/members', { headers: { authorization: 'Bearer ' + adminToken } })
  const list = await users.json()
  const target = (list.members ?? list).find(m => m.email === accounts.members[0].email)
  report.checks.memberId = target?.id
  const devices = await fetch(backend + '/api/admin/devices', { headers: { authorization: 'Bearer ' + adminToken } })
  const owned = (await devices.json()).filter(d => d.memberId === target.id)
  report.checks.devicesBefore = owned.length
  report.checks.deviceId = owned[0]?.deviceId ?? null
  if (owned[0]) {
    const revoke = await fetch(backend + `/api/admin/devices/${target.id}/${owned[0].deviceId}/revoke`, { method: 'POST', headers: { authorization: 'Bearer ' + adminToken } })
    report.checks.deviceRevokeStatus = revoke.status
  }
  const off = await fetch(backend + `/api/admin/members/${target.id}`, { method: 'PATCH', headers: { authorization: 'Bearer ' + adminToken, 'content-type': 'application/json' }, body: JSON.stringify({ active: false, expectedRevision: target.revision }) })
  report.checks.deactivateStatus = off.status
  report.checks.deactivateBody = (await off.text()).slice(0, 200)
  const meAfter = await page.evaluate(async (base) => { try { return (await fetch(base + '/api/auth/me', { credentials: 'include' })).status } catch (e) { return 'ERR' } }, report.pageOrigin)
  report.checks.meAfterRevoke = meAfter
  let colleaguesAfter = null; let workspaceDropped = false
  for (let i = 0; i < 30; i++) {
    const pages = browser.contexts().flatMap(c => c.pages()).filter(p => !p.isClosed())
    if (!pages.length) { workspaceDropped = true; break }
    for (const p of pages) {
      try {
        const status = (await p.evaluate(async (base) => { try { const r = await fetch(base + '/api/workdsh-collaboration', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'colleagues' }) }); return r.status } catch { return 'ERR' } }, report.pageOrigin))
        if (status === 401) colleaguesAfter = 401
        if (await p.getByRole('heading', { name: '选择使用方式' }).count() || await p.getByRole('button', { name: '企业登录', exact: true }).count()) workspaceDropped = true
      } catch {}
    }
    if (colleaguesAfter === 401 || workspaceDropped) break
    await new Promise(r => setTimeout(r, 1000))
  }
  report.checks.colleaguesAfterRevoke = colleaguesAfter
  report.checks.workspaceDroppedAfterRevoke = workspaceDropped
  report.checks.revocationDenied = meAfter === 401 && (colleaguesAfter === 401 || workspaceDropped)
  // Devices only register on visible-session ingest; revocation is asserted by the auth/collaboration denial.
  report.checks.deviceRegistration = report.checks.devicesBefore > 0
  const required = ['enterpriseLoginEnabled','loginPageOpened','enterpriseSessionOpened','meBeforeRevoke','colleaguesBeforeRevoke','deactivateStatus','revocationDenied']
  report.ok = required.every(k => report.checks[k] === true || report.checks[k] === 200) && report.checks.meAfterRevoke === 401
} catch (error) { report.ok = false; report.error = error.message }
finally {
  if (browser) { try { await browser.close() } catch {} }
  if (child.exitCode === null) child.kill('SIGTERM')
  writeFileSync(join(directory, 'revocation.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
}
