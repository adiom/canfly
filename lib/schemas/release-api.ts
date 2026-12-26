import { z } from 'zod'
import { artworkUrlSchema, editionFormatSchema, qualityTierSchema, releaseFormSchema, slugSchema } from '@/lib/schemas/studio'

const plainText = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\0<>]+$/)
const slug = slugSchema.max(160)
const secureUrl = artworkUrlSchema.refine(value => {
  if (value === null) return true
  const url = URL.parse(value)
  return !!url && !url.username && !url.password
})

export const releaseCreateSchema = z.object({
  title: releaseFormSchema.shape.title.pipe(plainText(300)),
  slug,
  description: plainText(8000).nullable().optional(),
  annotation: plainText(4000).nullable().optional(),
  genre: plainText(200).nullable().optional(),
  isbn: plainText(40).nullable().optional(),
  release_date: z.string().date().refine(value => !value.startsWith('0000-')).nullable().optional(),
  cover_image: secureUrl.optional(),
  authors: z.array(z.object({ name: plainText(200), role: plainText(100) }).strict()).max(32).optional(),
  show_in_catalog: z.boolean().optional(),
}).strict()

export const editionCreateSchema = z.object({
  format: editionFormatSchema,
  slug: slug.optional(),
  platform: plainText(200).nullable().optional(),
  external_url: secureUrl.optional(),
  artwork_url: secureUrl.optional(),
  quality_tier: qualityTierSchema.optional(),
  is_primary: z.boolean().optional(),
}).strict()

export const releasePatchSchema = releaseCreateSchema.partial().refine(value => Object.keys(value).length > 0)
// Формат издания задаётся только при создании: Studio его не меняет, а смена
// у издания с главами превратила бы HTML-главы в «страницы» или «треки».
export const editionPatchSchema = editionCreateSchema.omit({ format: true }).partial()
  .refine(value => Object.keys(value).length > 0)

export const uuidSchema = z.string().uuid().transform(value => value.toLowerCase())
export const releasePageSchema = z.object({
  limit: z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).pipe(z.number().max(100)).optional(),
  cursor: z.string().regex(/^[\w-]{48}$/).transform(value => Buffer.from(value, 'base64url').toString('utf8')).pipe(uuidSchema).optional(),
}).strict().transform(({ limit, cursor }) => ({ limit: limit ?? 20, cursor: cursor ?? null }))

export type ReleasePageInput = z.output<typeof releasePageSchema>
export type ReleaseCreate = z.output<typeof releaseCreateSchema>
export type ReleasePatch = z.output<typeof releasePatchSchema>
export type EditionCreate = z.output<typeof editionCreateSchema>
export type EditionPatch = z.output<typeof editionPatchSchema>
