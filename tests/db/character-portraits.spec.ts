import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

import { dbQuery } from '@/lib/db'
import { fetchCharacterById } from '@/lib/server/characters'
import {
  claimPortrait, finishPortrait, listPortraits, readPortraitPrompt, savePortraitPrompt, updatePortraitAvatar,
} from '@/lib/server/character-portraits'

test('портреты отделены от профиля; лимит и повтор защищены при одновременных запросах', async () => {
  const characterId = randomUUID()
  const otherId = randomUUID()
  const userId = randomUUID()
  const firstId = randomUUID()
  const original = '/original.png'
  const imageUrl = 'https://test.public.blob.vercel-storage.com/portrait.png'

  try {
    await dbQuery('INSERT INTO users (id, handle, display_name) VALUES ($1, $1::uuid::text, $2)', [userId, 'Автор'])
    await dbQuery(`INSERT INTO characters (id, slug, name, avatar) VALUES
      ($1, $1::uuid::text, 'Первый', $3), ($2, $2::uuid::text, 'Второй', $3)`, [characterId, otherId, original])
    await savePortraitPrompt(characterId, 'Серебристый силуэт')
    expect(await readPortraitPrompt(characterId)).toBe('Серебристый силуэт')
    expect(await fetchCharacterById(characterId)).not.toHaveProperty('prompt')
    expect(await readPortraitPrompt(otherId)).toBe('')

    const claims = await Promise.all(Array.from({ length: 2 }, () => claimPortrait(characterId, userId, firstId, 'Силуэт')))
    expect(claims.map((claim) => claim.kind).sort()).toEqual(['claimed', 'existing'])
    expect(await updatePortraitAvatar(characterId, original, { portraitId: firstId })).toBeNull()
    await finishPortrait(firstId, { status: 'ready', imageUrl })
    expect((await fetchCharacterById(characterId))?.avatar).toBe(original)
    expect(await updatePortraitAvatar(otherId, original, { portraitId: firstId })).toBeNull()
    expect(await updatePortraitAvatar(characterId, null, { portraitId: firstId })).toBeNull()
    expect(await updatePortraitAvatar(characterId, original, { portraitId: firstId })).toEqual({ avatar: imageUrl })

    const more = await Promise.all(Array.from({ length: 6 }, () => claimPortrait(characterId, userId, randomUUID(), 'Вариант')))
    expect(more.filter((claim) => claim.kind === 'claimed')).toHaveLength(4)
    expect(more.filter((claim) => claim.kind === 'limited')).toHaveLength(2)
    await dbQuery('UPDATE character_portraits SET created_at = now() - interval \'3 minutes\' WHERE character_id = $1 AND status = \'pending\'', [characterId])
    expect((await listPortraits(characterId)).items.filter((portrait) => portrait.status === 'unknown')).toHaveLength(4)
    await savePortraitPrompt(characterId, '')
    expect(await readPortraitPrompt(characterId)).toBe('')
    expect((await listPortraits(characterId)).items).toHaveLength(5)
  } finally {
    await dbQuery('DELETE FROM characters WHERE id IN ($1, $2)', [characterId, otherId])
    await dbQuery('DELETE FROM users WHERE id = $1', [userId])
  }
})
