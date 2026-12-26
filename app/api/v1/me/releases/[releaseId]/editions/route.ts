import { releaseApiRoute } from '@/lib/server/release-api-http'

export const GET = releaseApiRoute('owner', 'editions')
export const POST = releaseApiRoute('owner', 'editions', 'createEdition')
