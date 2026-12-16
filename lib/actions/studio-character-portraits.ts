'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { generatePortraitSchema, portraitPromptSchema } from '@/lib/schemas/character-portrait'
import { generateBanitaPortrait } from '@/lib/server/banita'
import {
  claimPortrait, finishPortrait, listPortraits, savePortraitPrompt, updatePortraitAvatar,
} from '@/lib/server/character-portraits'
import { requireStudioAdminSession } from '@/lib/server/studio-auth'

const uuid = z.string().uuid()
const avatarText = z.string().trim().max(2000).nullable()
const avatarSource = z.union([z.object({ portraitId: uuid }), z.object({ avatar: avatarText })])

async function requireAdmin() {
  const session = await requireStudioAdminSession()
  if (!session) throw new Error('Нет доступа к портретам')
  return session
}

export async function savePortraitPromptAction(characterId: string, input: string) {
  await requireAdmin()
  const prompt = portraitPromptSchema.parse(input)
  await savePortraitPrompt(uuid.parse(characterId), prompt)
  return prompt
}

export async function listPortraitsAction(characterId: string, before?: string) {
  await requireAdmin()
  return listPortraits(uuid.parse(characterId), uuid.optional().parse(before))
}

export async function generatePortraitAction(characterId: string, input: z.input<typeof generatePortraitSchema>) {
  const session = await requireAdmin()
  const id = uuid.parse(characterId)
  const { requestId, prompt } = generatePortraitSchema.parse(input)
  const apiKey = process.env.BANITA_API_KEY?.trim()
  if (!apiKey) return { error: 'Генерация Banita не настроена' }

  const claim = await claimPortrait(id, session.user.id, requestId, prompt)
  if (claim.kind === 'existing') return { portrait: claim.portrait }
  if (claim.kind === 'limited') return { error: 'Достигнут лимит: 5 попыток за последний час' }
  if (claim.kind === 'missing') return { error: 'Персонаж не найден' }
  if (claim.kind === 'conflict') return { error: 'Этот запрос уже использован' }

  const result = await generateBanitaPortrait(prompt, apiKey)
  const portrait = await finishPortrait(requestId, result)
  return portrait ? { portrait } : { error: 'Не удалось подтвердить результат. Проверьте историю.' }
}

export async function updatePortraitAvatarAction(
  characterId: string, expected: string | null, input: z.input<typeof avatarSource>,
) {
  await requireAdmin()
  const id = uuid.parse(characterId)
  const source = avatarSource.parse(input)
  if ('avatar' in source && source.avatar) {
    const url = source.avatar
    const valid = /^\/(?![\\/])/.test(url) || z.string().url().refine((value) => /^https?:\/\//i.test(value)).safeParse(url).success
    if (!valid) return { error: 'Укажите URL изображения или путь на Canfly' }
  }
  const updated = await updatePortraitAvatar(id, z.string().nullable().parse(expected), source)
  if (!updated) return { error: 'Аватар изменился или вариант недоступен. Обновите страницу.' }

  revalidatePath(`/studio/characters-v2/${id}`)
  revalidatePath(`/studio/characters/${id}`)
  revalidatePath('/studio/characters')
  revalidatePath('/characters')
  revalidatePath('/characters/[slug]', 'layout')
  return updated
}
