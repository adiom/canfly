import 'server-only'

import { cache } from 'react'
import { notFound } from 'next/navigation'
import { auth } from '@/app/(auth)/auth'
import { tactId } from '@/lib/schemas/tact'
import { findTactOwner } from '@/lib/server/tact/owner-store'

export const getTactOwner = cache(async () => {
  if (process.env.CANFLY_TACT_PRIVATE_BUILD !== '1') return null
  if (!tactId.safeParse(process.env.CANFLY_TACT_OWNER_ID).success) return null
  const session = await auth()
  return findTactOwner(session?.user?.id)
})

export async function requireTactOwner() {
  const owner = await getTactOwner()
  if (!owner) notFound()
  return owner
}
