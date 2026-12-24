import { tactId } from '@/lib/schemas/tact'

export function configuredTactOwner(configuredId: unknown, sessionId: unknown): string | null {
  const owner = tactId.safeParse(configuredId)
  const session = tactId.safeParse(sessionId)
  return owner.success && session.success && owner.data === session.data ? owner.data : null
}
