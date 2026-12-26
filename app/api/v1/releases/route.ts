import { releaseApiRoute } from '@/lib/server/release-api-http'

export const GET = releaseApiRoute('public', 'releases')
