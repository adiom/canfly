import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { STUDIO_READ_WRITE } from '@/lib/schemas/studio-oauth'
import { signOAuthConsent } from '@/lib/server/oauth-consent'
import { getCurrentUser } from '@/lib/server/session'
import { studioOAuthConfig, validateStudioAuthorization } from '@/lib/server/studio-oauth'
import { consentStudioAuthorization } from './actions'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Подключение внешнего клиента Studio — Canfly',
  robots: { index: false, follow: false },
}

export default async function StudioAuthorizePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  if (!studioOAuthConfig()) notFound()
  const request = validateStudioAuthorization(await searchParams)
  if (!request) return <main className="mx-auto max-w-lg p-8">Недействительный запрос. Начните подключение заново в клиенте.</main>
  const user = await getCurrentUser()
  if (!user) {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(request)) if (value) query.set(key, value)
    const destination = `/oauth/studio/authorize?${query}`
    return <main className="mx-auto max-w-lg p-8"><Link href={`/login?redirect=${encodeURIComponent(destination)}`}>Войти в Canfly</Link></main>
  }
  if (user.public_role !== 'author') {
    return <main className="mx-auto max-w-lg p-8">Подключение доступно только авторам Canfly.</main>
  }
  const signed = signOAuthConsent('studio', user.id, request)
  if (!signed) notFound()
  return (
    <main className="mx-auto max-w-lg space-y-4 p-8">
      <h1 className="text-xl font-semibold">Подключить внешний клиент Studio?</h1>
      <p>Аккаунт: {user.display_name}{user.handle ? ` (@${user.handle})` : ''}</p>
      <p>Адрес клиента: {new URL(request.redirect_uri).origin}</p>
      <p>Клиент сможет читать метаданные ваших релизов и изданий, включая черновики.</p>
      {request.scope === STUDIO_READ_WRITE && <p>Также сможет создавать и редактировать черновики, но не публиковать их.</p>}
      <form action={consentStudioAuthorization} className="flex gap-4">
        <input type="hidden" name="request" value={signed} />
        <button type="submit" name="decision" value="allow">Разрешить доступ</button>
        <button type="submit" name="decision" value="deny">Отклонить</button>
      </form>
    </main>
  )
}
