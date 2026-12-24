import type { Metadata } from 'next'
import { CalendarDays, Folder, ListTodo } from 'lucide-react'
import { requireTactOwner } from '@/lib/server/tact/auth'
import { TactNav, TactNavItem } from './_components/nav'

export const metadata: Metadata = {
  title: 'Canfly Tact',
  description: 'Закрытый планировщик Canfly.',
  robots: { index: false, follow: false },
  openGraph: null,
  twitter: null,
}

const navigation = [
  { href: '/tact', label: 'Сегодня', icon: CalendarDays },
  { href: '/tact/projects', label: 'Проекты', icon: Folder },
  { href: '/tact/tasks', label: 'Задачи', icon: ListTodo },
]

export default async function TactLayout({ children }: { children: React.ReactNode }) {
  await requireTactOwner()

  return (
    <div className="min-h-dvh bg-background text-foreground md:grid md:grid-cols-[13rem_minmax(0,1fr)]">
      <aside className="border-b bg-card md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0">
        <div className="px-5 py-5 text-lg font-semibold">Canfly Tact</div>
        <TactNav>
          {navigation.map(({ href, label, icon: Icon }) => (
            <TactNavItem key={href} href={href}><Icon aria-hidden="true" size={17} />{label}</TactNavItem>
          ))}
        </TactNav>
      </aside>
      <main className="mx-auto w-full max-w-6xl min-w-0 px-4 py-6 sm:px-8 md:py-10">
        {children}
      </main>
    </div>
  )
}
