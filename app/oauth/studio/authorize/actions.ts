'use server'

import { redirect } from 'next/navigation'
import { verifyOAuthConsent } from '@/lib/server/oauth-consent'
import { checkRateLimit } from '@/lib/server/rate-limit'
import { getCurrentUser } from '@/lib/server/session'
import { issueStudioAuthorizationCode, studioAuthorizationRedirect, validateStudioAuthorization } from '@/lib/server/studio-oauth'

export async function consentStudioAuthorization(form: FormData) {
  const user = await getCurrentUser()
  if (!user || user.public_role !== 'author') redirect('/oauth/studio/authorize')
  const request = validateStudioAuthorization(verifyOAuthConsent('studio', user.id, form.get('request')))
  if (!request) redirect('/oauth/studio/authorize')
  if (form.get('decision') !== 'allow') redirect(studioAuthorizationRedirect(request, { error: 'access_denied' }))

  const limit = await checkRateLimit({ bucket: 'studio-oauth-consent', subject: user.id, limit: 15, windowSeconds: 60 })
  if (!limit.allowed) redirect(studioAuthorizationRedirect(request, { error: 'temporarily_unavailable' }))

  const code = await issueStudioAuthorizationCode(request, user.id).catch(() => null)
  redirect(studioAuthorizationRedirect(request, code ? { code } : { error: 'access_denied' }))
}
