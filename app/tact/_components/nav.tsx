'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function TactNav({ children }: { children: React.ReactNode }) {
  return <nav aria-label="Canfly Tact" className="flex flex-wrap gap-1 px-3 pb-3 md:flex-col">{children}</nav>
}

export function TactNavItem({ href, children }: { href: string; children: React.ReactNode }) {
  const pathname = usePathname()
  const active = pathname === href || (href !== '/tact' && pathname.startsWith(`${href}/`))
  return (
    <Link
      href={href}
      prefetch={false}
      aria-current={active ? 'page' : undefined}
      className={cn(buttonVariants({ variant: active ? 'secondary' : 'ghost' }), 'justify-start px-2 sm:px-3')}
    >
      {children}
    </Link>
  )
}
