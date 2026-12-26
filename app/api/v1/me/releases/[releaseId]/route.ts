import { releaseApiRoute } from '@/lib/server/release-api-http'

export const GET = releaseApiRoute('owner', 'release')
export const PATCH = releaseApiRoute('owner', 'release', 'patchRelease')
