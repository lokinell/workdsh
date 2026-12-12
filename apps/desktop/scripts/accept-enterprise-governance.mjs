/**
 * Enterprise governance acceptance leg on the packaged app: a company model reached through the
 * organization gateway, the visible body syncing into the admin surface, and device revocation
 * stopping that sync while the app keeps running.
 *
 * Requires the packaged app, an enterprise login fixture and the admin credentials (see README of
 * the acceptance run). Precondition matches revoke-leg.mjs: an isolated home with the Enterprise
 * Connection plugin installed and enterprise-backend.json pointing at the backend.
 */
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { createWriteStream, mkdtempSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const require = createRequire(new URL('../../web/package.json', import.meta.url))
const { chromium } = require('@playwright/test')
const app = process.env.WORKDSH_TEST_APP
const home = process.env.WORKDSH_TEST_USER_DATA
const backend = process.env.WORKDSH_TEST_BACKEND
const gatewayUrl = process.env.WORKDSH_TEST_GATEWAY_URL
const gatewayKey = process.env.WORKDSH_TEST_GATEWAY_KEY
for (const [name, value] of Object.entries({ WORKDSH_TEST_APP: app, WORKDSH_TEST_USER_DATA: home, WORKDSH_TEST_BACKEND: backend, WORKDSH_TEST_GATEWAY_URL: gatewayUrl, WORKDSH_TEST_GATEWAY_KEY: gatewayKey, WORKDSH_TEST_ACCOUNTS: process.env.WORKDSH_TEST_ACCOUNTS, WORKDSH_TEST_ADMIN_EMAIL: process.env.WORKDSH_TEST_ADMIN_EMAIL, WORKDSH_TEST_ADMIN_PASSWORD: process.env.WORKDSH_TEST_ADMIN_PASSWORD })) if (!value) throw new Error('Missing acceptance configuration: ' + name)
const accounts = JSON.parse(readFileSync(process.env.WORKDSH_TEST_ACCOUNTS, 'utf8'))
const directory = mkdtempSync(join(tmpdir(), 'workdsh-governance-'))
const report = { app, home, directory, backend, checks: {} }
const env = { ...process.env, WORKDSH_DESKTOP_USER_DATA: home }
for (const key of Object.keys(env)) if (/KEY|SECRET|TOKEN|PASSWORD|^DSH_|^NODE_OPTIONS$|^NODE_PATH$/.test(key)) delete env[key]
// 每次验收都登记一台新设备：旧 device.json 会被上一次运行撤销，正文同步随后一律 403。
const enterpriseRoot = join(home, 'enterprise')
const spaceFolder = existsSync(enterpriseRoot) ? readdirSync(enterpriseRoot).find(name => existsSync(join(enterpriseRoot, name, 'device.json'))) : undefined
if (spaceFolder) { rmSync(join(enterpriseRoot, spaceFolder, 'device.json')); rmSync(join(enterpriseRoot, spaceFolder, 'dsh/enterprise-visible-sync.json'), { force: true }); rmSync(join(enterpriseRoot, spaceFolder, 'dsh/sessions'), { recursive: true, force: true }) }
const log = createWriteStream(join(directory, 'application.log'))
const child = spawn(join(app, 'Contents/MacOS/WorkDSH'), ['--remote-debugging-port=19531', '--remote-debugging-address=127.0.0.1', '--lang=zh-CN'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
child.stdout.pipe(log); child.stderr.pipe(log)
let browser
const pages = () => browser.contexts().flatMap(c => c.pages()).filter(p => !p.isClosed())
const waitPage = async (test, timeout) => { const until = Date.now() + timeout; while (Date.now() < until) { for (const p of pages()) { try { if (await test(p)) return p } catch {} } await new Promise(r => setTimeout(r, 400)) } throw new Error('The application page the acceptance expects did not appear') }
const dismiss = async p => { await p.waitForTimeout(2000); let clean = 0; for (let i = 0; i < 40 && clean < 2; i++) { if (!await p.locator('[role=presentation]').count()) { clean++; await p.waitForTimeout(600); continue } clean = 0; const b = p.locator('[role=presentation]').last().getByRole('button', { name: /^(继续|关闭|知道了|确定|我已知晓)$/ }); if (await b.count()) { try { await b.last().click({ timeout: 4000 }) } catch {} } else await p.keyboard.press('Escape').catch(() => {}); await p.waitForTimeout(600) } }
let adminToken
const admin = async (path, init = {}) => {
  const response = await fetch(backend + path, { ...init, headers: { authorization: 'Bearer ' + adminToken, 'content-type': 'application/json', ...init.headers } })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}
const outboxFile = () => spaceFolder && join(enterpriseRoot, spaceFolder, 'dsh/enterprise-visible-sync.json')
const outboxSession = prompt => { const file = outboxFile(); if (!file || !existsSync(file)) return null; const state = JSON.parse(readFileSync(file, 'utf8')); return Object.values(state.sessions).find(session => session.entries.some(entry => entry.text.includes(prompt))) ?? null }
const sendTurn = async (page, prompt) => {
  const box = page.locator('[contenteditable="true"]').first()
  await box.click(); await box.type(prompt); await page.waitForTimeout(600); await page.keyboard.press('Enter')
  await page.getByText(/已完成|出错|失败/, { exact: false }).locator('visible=true').last().waitFor({ timeout: 180000 })
  return page.locator('body').innerText()
}
try {
  for (let pass = 0; pass < 150; pass++) { try { browser = await chromium.connectOverCDP('http://127.0.0.1:19531'); break } catch { await new Promise(r => setTimeout(r, 200)) } }
  if (!browser) throw new Error('The packaged application did not expose its test browser endpoint')
  const entry = await waitPage(p => p.getByRole('heading', { name: '选择使用方式' }).count(), 60000)
  if (await entry.locator('#portal').count()) await entry.locator('#portal').fill(backend)
  await entry.getByRole('button', { name: '企业登录', exact: true }).click({ noWaitAfter: true })
  const login = await waitPage(p => p.locator('#account').count(), 30000)
  await login.locator('#account').fill(accounts.members[0].email)
  await login.locator('#password').fill(accounts.members[0].password)
  await login.getByRole('button', { name: '登录并在本机运行' }).click({ noWaitAfter: true })
  const page = await waitPage(p => /^http:\/\/127\.0\.0\.1:/.test(p.url()) && p.getByText('新会话', { exact: true }).count(), 180000)
  await dismiss(page)
  report.checks.enterpriseSessionOpened = true
  const origin = new URL(page.url()).origin

  // 公司模型：成员按 README 的自定义模型 API 填入口，请求经组织网关转发。
  await page.locator('[aria-label="账号菜单"]').first().click()
  await page.waitForTimeout(1200)
  await page.getByText('设置', { exact: true }).locator('visible=true').first().click()
  await page.waitForTimeout(2500)
  await page.getByText('模型', { exact: true }).locator('visible=true').last().click()
  await page.waitForTimeout(2000)
  await page.getByRole('button', { name: '添加模型提供商', exact: true }).first().click()
  await page.waitForTimeout(1500)
  await page.getByText('自定义模型 API', { exact: true }).locator('visible=true').first().click()
  await page.waitForTimeout(1500)
  // 复用的 home 里可能已有同名提供商（Provider ID 唯一），每次验收用新 ID。
  await page.locator('[aria-label="Provider ID"]').fill('company-gateway-' + Date.now())
  await page.locator('[aria-label="显示名称"]').last().fill('公司网关')
  await page.locator('[aria-label="API 地址"]').last().fill(gatewayUrl)
  await page.locator('[aria-label="API 协议"]').last().selectOption('openai-completions')
  await page.locator('[aria-label="API 密钥"]').last().fill(gatewayKey)
  await page.getByRole('button', { name: '添加模型', exact: true }).last().click()
  await page.waitForTimeout(1200)
  await page.locator('[aria-label^="模型 ID"]').last().fill('acceptance-model')
  await page.locator('[aria-label^="显示名称 "]').last().fill('公司模型')
  await page.getByRole('button', { name: '创建提供商', exact: true }).last().click()
  await page.waitForTimeout(2500)
  report.checks.customProviderCreated = await page.getByText('公司网关', { exact: true }).locator('visible=true').count() > 0 && !await page.getByRole('button', { name: '创建提供商', exact: true }).last().isVisible()
  await page.screenshot({ path: join(directory, 'custom-provider.png') }).catch(() => {})
  await page.getByRole('button', { name: '关闭', exact: true }).locator('visible=true').first().click()
  await page.waitForTimeout(1500)

  // 新会话：本机 dsh 会话 ID 复用到后台已有记录时会被拒（正文前缀不可改），验收必须开新会话。
  await page.getByText('新会话', { exact: true }).locator('visible=true').first().click()
  await page.waitForTimeout(2500)
  // 选中公司模型，确认回复来自网关背后的上游。
  const picker = page.getByText('请选择模型', { exact: true }).locator('visible=true')
  if (await picker.count()) await picker.first().click()
  else await page.locator('[aria-label="账号菜单"]').first().click()
  await page.waitForTimeout(1500)
  await page.getByText('公司模型', { exact: true }).locator('visible=true').last().click()
  await page.waitForTimeout(1200)
  const prompt = '正文同步验收 ' + Date.now()
  report.checks.companyModelReplied = /已完成/.test(await sendTurn(page, prompt)) && !/出错|失败/.test(await page.locator('body').innerText())
  await page.screenshot({ path: join(directory, 'company-model-reply.png') }).catch(() => {})

  // 正文同步：本机 outbox 确认到最新 revision，后台能读到同一段文字。
  let synced = null
  for (let i = 0; i < 90; i++) { const session = outboxSession(prompt); if (session && session.acknowledged === session.entries.length && session.entries.length >= 2) { synced = session; break } await page.waitForTimeout(1000) }
  report.checks.outboxAcknowledged = synced !== null && !synced.error
  report.checks.visibleEntries = synced ? synced.entries.map(e => e.role + ':' + e.text.slice(0, 40)) : null

  const loginResponse = await fetch(backend + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.WORKDSH_TEST_ADMIN_EMAIL, password: process.env.WORKDSH_TEST_ADMIN_PASSWORD }) })
  adminToken = (await loginResponse.json()).token
  const memberList = await admin('/api/admin/members')
  const member = (memberList.body.members ?? memberList.body).find(m => m.email === accounts.members[0].email)
  const deviceList = await admin('/api/admin/devices')
  const device = deviceList.body.filter(d => d.memberId === member.id && !d.revoked)[0]
  report.checks.deviceRegistered = device !== undefined
  const texts = value => (value?.messages ?? []).flatMap(m => (m.content ?? []).filter(c => c.type === 'text').map(c => c.text))
  const readBodies = async () => {
    const sessions = await admin('/api/admin/sessions')
    const own = sessions.body.filter(s => s.memberId === member.id && s.sessionId.startsWith('desktop-body:'))
    const details = await Promise.all(own.map(s => admin('/api/admin/sessions/' + member.id + '/' + encodeURIComponent(s.sessionId))))
    return details.flatMap(d => texts(d.body))
  }
  let held = []
  for (let i = 0; i < 60; i++) { held = await readBodies(); if (held.some(t => t.includes(prompt))) break; await page.waitForTimeout(1000) }
  report.checks.adminSeesVisibleText = held.some(t => t.includes(prompt))
  report.checks.adminVisibleText = held.slice(0, 6).map(t => t.slice(0, 40))
  const usage = await admin('/api/admin/model-usage?from=0&to=' + Date.now())
  report.checks.gatewayUsage = usage.body.filter(r => r.scopeId === member.id).map(r => ({ requests: r.requests, tokens: r.tokens, unattributed: r.scope }))
  report.checks.gatewayBilled = report.checks.gatewayUsage.some(r => r.requests > 0)

  // 撤权立即生效：设备被撤销后新正文不再入库。
  const revoke = await admin('/api/admin/devices/' + member.id + '/' + device.deviceId + '/revoke', { method: 'POST' })
  report.checks.deviceRevokeStatus = revoke.status === 200
  report.checks.deviceRevoked = (await admin('/api/admin/devices')).body.find(d => d.deviceId === device.deviceId)?.revoked === true
  const afterPrompt = '撤权后正文 ' + Date.now()
  await sendTurn(page, afterPrompt)
  let rejected = null
  for (let i = 0; i < 60; i++) { const session = outboxSession(afterPrompt); if (session?.error || (session && session.pending && session.acknowledged < session.entries.length)) { rejected = session.error ?? 'pending'; break } await page.waitForTimeout(1000) }
  report.checks.revokedSyncRejected = rejected !== null
  report.checks.postRevokeTextStored = (await readBodies()).some(t => t.includes(afterPrompt))
  await page.screenshot({ path: join(directory, 'after-revoke.png') }).catch(() => {})
  // 设备撤销只收窄设备能力：成员会话仍在，协作继续，但正文同步与新记录被拒。
  report.checks.memberAuthAfterDeviceRevoke = (await page.evaluate(async base => (await fetch(base + '/api/auth/me', { credentials: 'include' })).status, origin)) === 200
  report.checks.collaborationAfterDeviceRevoke = (await page.evaluate(async base => (await fetch(base + '/api/workdsh-collaboration', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'colleagues' }) })).status, origin))
  report.checks.origin = origin
  report.ok = ['enterpriseSessionOpened', 'customProviderCreated', 'companyModelReplied', 'outboxAcknowledged', 'deviceRegistered', 'adminSeesVisibleText', 'gatewayBilled', 'deviceRevokeStatus', 'deviceRevoked', 'revokedSyncRejected', 'memberAuthAfterDeviceRevoke'].every(k => report.checks[k] === true) && report.checks.postRevokeTextStored === false && report.checks.collaborationAfterDeviceRevoke === 200
} catch (error) {
  report.ok = false; report.error = error.message
  for (const p of pages()) { try { report.lastPage = { url: p.url().slice(0, 80), text: (await p.locator('body').innerText()).slice(-700) }; await p.screenshot({ path: join(directory, 'failure.png') }) } catch {} }
} finally {
  if (browser) { try { await browser.close() } catch {} }
  if (child.exitCode === null) child.kill('SIGTERM')
  delete report.adminToken
  createWriteStream(join(directory, 'report.json')).end(JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
}
if (!report.ok) process.exitCode = 1
