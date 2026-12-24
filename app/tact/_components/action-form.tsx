'use client'

import { startTransition, useActionState, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { submitTactCommand } from '@/lib/actions/tact'

export function ActionForm({
  children, requestId, hidden, submit, secondary = false,
}: {
  children?: React.ReactNode
  requestId: string
  hidden: Record<string, string | number>
  submit: string
  secondary?: boolean
}) {
  const [state, dispatch, pending] = useActionState(submitTactCommand, { message: '' })
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (state.message && !state.error) form.current?.reset()
  }, [state])

  return (
    <form
      ref={form}
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault()
        if (pending) return
        const data = new FormData(event.currentTarget)
        startTransition(() => dispatch(data))
      }}
      className="min-w-0"
    >
      <input type="hidden" name="requestId" value={requestId} />
      {Object.entries(hidden).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <fieldset disabled={pending} className="min-w-0 space-y-3">
        {children}
        <Button type="submit" variant={secondary ? 'outline' : 'default'} className="h-auto min-h-9 whitespace-normal py-2">
          {pending ? 'Сохраняем…' : submit}
        </Button>
      </fieldset>
      {state.message && (
        <p role={state.error ? 'alert' : 'status'} className={`mt-2 text-sm ${state.error ? 'text-destructive' : 'text-muted-foreground'}`}>
          {state.message}
        </p>
      )}
    </form>
  )
}
