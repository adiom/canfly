import Link from 'next/link'
import { buttonVariants } from '@/components/ui/button'
import { getTactAgenda } from '@/lib/server/tact/queries'
import { Heading, Panel, TaskList } from './_components/ui'

export default async function TactTodayPage({ searchParams }: {
  searchParams: Promise<{ period?: string | string[] }>
}) {
  const period = (await searchParams).period === 'week' ? 'week' : 'day'
  const { today, monday, agenda } = await getTactAgenda(period)
  const scheduled = agenda.filter((task) => period === 'week'
    ? task.planned_week === monday || (task.planned_on && task.planned_on >= monday
      && (Date.parse(task.planned_on) - Date.parse(monday)) / 86400000 < 7)
    : task.planned_on === today)

  return (
    <>
      <Heading title={period === 'day' ? 'Сегодня' : 'Неделя'}>
        <p className="text-sm text-muted-foreground">{period === 'day' ? today : `Неделя с ${monday}`}</p>
      </Heading>
      <nav aria-label="Период" className="mb-5 flex flex-wrap gap-2">
        <Link prefetch={false} href="/tact" aria-current={period === 'day' ? 'page' : undefined}
          className={buttonVariants({ variant: period === 'day' ? 'secondary' : 'outline' })}>День</Link>
        <Link prefetch={false} href="/tact?period=week" aria-current={period === 'week' ? 'page' : undefined}
          className={buttonVariants({ variant: period === 'week' ? 'secondary' : 'outline' })}>Неделя</Link>
        <Link prefetch={false} href="/tact/tasks#new-task" className={buttonVariants({ variant: 'outline' })}>Новая задача</Link>
      </nav>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Запланировано"><TaskList tasks={scheduled} empty="На этот период ничего не назначено." /></Panel>
        <div className="grid content-start gap-4">
          <Panel title="На проверке"><TaskList tasks={agenda.filter((task) => task.status === 'review')} empty="Нет результатов на проверке." /></Panel>
          <Panel title="Заблокировано"><TaskList tasks={agenda.filter((task) => task.blocked)} empty="Открытых блокировок нет." /></Panel>
        </div>
      </div>
    </>
  )
}
