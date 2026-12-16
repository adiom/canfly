import { z } from 'zod'

export const portraitPromptLimit = 2000
export const portraitPageSize = 12

export const portraitPromptSchema = z.string().trim().max(portraitPromptLimit)
export const generatePortraitSchema = z.object({
  requestId: z.string().uuid(),
  prompt: portraitPromptSchema.pipe(z.string().min(1)),
  publishToBanita: z.literal(true),
})

export type CharacterPortrait = {
  id: string
  prompt: string
  status: 'pending' | 'ready' | 'failed' | 'unknown'
  imageUrl: string | null
  createdAt: string
}
