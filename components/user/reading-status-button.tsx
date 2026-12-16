'use client'

import Link from 'next/link'
import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { updateReadingStatus } from '@/lib/actions/reading-shelf'

export function ReadingStatusButton({ editionId, completed, inReader = false }: {
  editionId: string
  completed: boolean
  inReader?: boolean
}) {
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')
  const [confirmed, setConfirmed] = useState(false)

  if (inReader && (completed || confirmed)) {
    return (
      <span role="status" className="inline-flex items-center gap-3">
        Дочитано
        <Link className="underline underline-offset-4" href="/profile/reading">На мою полку</Link>
      </span>
    )
  }

  function changeStatus() {
    setError('')
    startTransition(async () => {
      try {
        const result = await updateReadingStatus({ editionId, completed: !completed })
        if (result.error) setError(result.error)
        else setConfirmed(result.completed === true)
      } catch {
        setError('Не удалось сохранить. Попробуйте ещё раз.')
      }
    })
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-x-3">
      <Button type="button" variant="ghost" size="sm" className="text-xs underline underline-offset-4"
        disabled={pending} onClick={changeStatus}>
        {completed ? 'Вернуть в «Читаю»' : 'Отметить как прочитанное'}
      </Button>
      {error && <span role="alert" className="text-xs">{error}</span>}
    </span>
  )
}
