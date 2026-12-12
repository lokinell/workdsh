/** Enterprise SSO login: the system browser runs the OIDC flow; the token stays in Main. */
import { shell } from 'electron'
import { oidcDeviceLogin } from '../../../packages/providers/identity-oidc/dist/services/device-login.js'
import { EnterpriseLogin } from './enterprise-auth.ts'

export async function ssoEnterpriseLogin(backendUrl: string): Promise<EnterpriseLogin> {
  const session = await oidcDeviceLogin({
    backendUrl,
    openBrowser: async url => { await shell.openExternal(url) },
  })
  return EnterpriseLogin.adoptVerified(session.backendUrl, session.token, session.member)
}
