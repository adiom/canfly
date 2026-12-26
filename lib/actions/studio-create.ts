'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { createNewsDraft } from '@/lib/server/news-studio'
import { createOwnedRelease } from '@/lib/server/releases'
import { requireStudioSession } from '@/lib/server/studio-auth'

export type DraftType = 'release' | 'news'

/**
 * Создаёт пустой черновик выбранного типа и редиректит в редактор Studio.
 * UX-контракт: кнопка «+ НОВЫЙ» → хаб /studio/new → выбор типа → мгновенный
 * INSERT пустой строки (status='draft') → редирект в редактор.
 */
export async function createDraftAction(formData: FormData) {
  const session = await requireStudioSession()
  if (!session) redirect('/login')

  const type = formData.get('type')
  if (type === 'release') {
    return createReleaseDraft(session.user.id)
  }
  if (type === 'news') {
    const news = await createNewsDraft(session.user.id)
    revalidatePath('/studio/news')
    redirect(`/studio/news/${news.id}`)
  }
  redirect('/studio/new')
}

async function createReleaseDraft(userId: string) {
  const release = await createOwnedRelease(userId, { title: 'Без названия', slug: `release-${Date.now()}` })

  revalidatePath('/studio')
  redirect(`/studio/releases/${release.id}`)
}
