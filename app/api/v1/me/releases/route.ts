import { releaseApiRoute } from '@/lib/server/release-api-http'

export const GET = releaseApiRoute('owner', 'releases')
export const POST = releaseApiRoute('owner', 'releases', 'createRelease')
