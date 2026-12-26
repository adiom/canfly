import { releaseApiRoute } from '@/lib/server/release-api-http'

export const GET = releaseApiRoute('owner', 'edition')
export const PATCH = releaseApiRoute('owner', 'edition', 'patchEdition')
