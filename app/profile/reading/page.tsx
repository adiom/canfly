import Image from 'next/image'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { BookOpen } from 'lucide-react'
import { SiteHeader } from '@/components/site-header'
import { Button } from '@/components/ui/button'
import { ReadingShelf } from '@/components/user/reading-shelf'
import { CATALOG_PATH } from '@/lib/nav'
import { getCurrentUser } from '@/lib/server/session'
import { fetchShelf } from '@/lib/server/user-profile'
import { getEditionTocUrl } from '@/lib/utils/editions'

export const metadata = { title: 'Моя полка | canfly' }

export default async function ReadingLibraryPage() {
  const user = await getCurrentUser()
  if (!user) redirect('/login?redirect=/profile/reading')

  const shelf = await fetchShelf(user.id, 'library')
  const reading = shelf.filter(item => !item.completed)
  const finished = shelf.filter(item => item.completed)
  const recent = reading[0]

  return (
    <div className="min-h-screen bg-cf-bg text-cf-text-1">
      <SiteHeader activePath="/profile/reading" />
      <main className="mx-auto max-w-4xl px-5 py-10 md:px-8 md:py-16">
        <Link href="/profile" className="text-sm text-cf-text-2 hover:underline">← Профиль</Link>
        <h1 className="my-6 font-[family-name:var(--font-cormorant)] text-5xl md:text-6xl">Моя полка</h1>
        {recent && (
          <section aria-labelledby="continue-reading" className="my-8 flex items-center gap-5 border-y border-cf-text-1/15 bg-cf-bg-2 p-5 md:gap-8">
            {recent.cover_image
              ? <Image src={recent.cover_image} alt="" width={104} height={144} className="w-20 shrink-0 object-cover md:w-26" />
              : <BookOpen aria-hidden className="w-12 shrink-0 text-cf-text-3" />}
            <div className="min-w-0">
              <h2 id="continue-reading" className="text-xs uppercase tracking-widest text-cf-text-2">Продолжить чтение</h2>
              <p className="my-2 text-2xl font-semibold">{recent.release_title}</p>
              <p className="mb-4 text-sm text-cf-text-2">
                {recent.format === 'magazine' ? 'Статья' : 'Глава'} {recent.chapter_number} · {recent.chapter_title} · {Math.round(recent.progress_percent)}%
              </p>
              <Button asChild><Link href={getEditionTocUrl(recent.release_slug, { ...recent, slug: recent.edition_slug })}>Продолжить</Link></Button>
            </div>
          </section>
        )}
        {shelf.length === 0 && (
          <div className="my-8 space-y-3">
            <p>Полка пока пуста.</p>
            <Button asChild><Link href={CATALOG_PATH}>Выбрать книгу</Link></Button>
          </div>
        )}
        {[{ title: 'Читаю', items: reading }, { title: 'Дочитано', items: finished }].map(({ title, items }) => (
          <section key={title} aria-label={title} className="mt-8">
            <h2 className="mb-3 text-xl font-semibold">{title} <span className="font-normal text-cf-text-3">{items.length}</span></h2>
            {items.length > 0 && <ReadingShelf items={items} editable />}
          </section>
        ))}
      </main>
    </div>
  )
}
