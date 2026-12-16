'use server'

import { refresh, revalidatePath } from 'next/cache'
import { z } from 'zod'
import { setReadingCompleted } from '@/lib/server/reading-progress'
import { getCurrentUser } from '@/lib/server/session'

const readingStatus = z.object({ editionId: z.string().uuid(), completed: z.boolean() })

export async function updateReadingStatus(input: z.infer<typeof readingStatus>) {
  const user = await getCurrentUser()
  if (!user) return { error: 'Войдите в аккаунт, чтобы изменить полку.' }
  const parsed = readingStatus.safeParse(input)
  if (!parsed.success) return { error: 'Некорректная отметка чтения.' }

  const { editionId, completed } = parsed.data
  const mark = await setReadingCompleted(editionId, user.id, completed)
  if (!mark) return { error: 'Издание недоступно.' }

  revalidatePath('/profile/reading')
  revalidatePath('/user')
  refresh()
  return { completed: mark.completed }
}
