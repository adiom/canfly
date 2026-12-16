import { expect, test } from '@playwright/test'
import { createCharacterPostSchema, updateCharacterPostSchema } from '@/lib/schemas/character-post'

test('новый пост принимает URL фото без поля удаления', () => {
  const form = new FormData()
  const imageUrl = 'https://example.com/photo.png'

  expect(createCharacterPostSchema.parse({
    content: 'Текст поста',
    image_url: imageUrl,
    remove_image: form.get('remove_image'),
  })).toMatchObject({ image_url: imageUrl, remove_image: false })
})

test('редактирование отличает отсутствующее поле от явного удаления фото', () => {
  const form = new FormData()

  expect(updateCharacterPostSchema.parse({ remove_image: form.get('remove_image') }).remove_image).toBe(false)
  form.set('remove_image', 'true')
  expect(updateCharacterPostSchema.parse({ remove_image: form.get('remove_image') }).remove_image).toBe(true)
})
