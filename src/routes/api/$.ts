import { createFileRoute } from '@tanstack/react-router'

async function delegateToHono({ request }: { request: Request }) {
  const { getHonoApp } = await import('@/server/app')
  return getHonoApp().fetch(request)
}

export const Route = createFileRoute('/api/$')({
  server: {
    handlers: {
      GET: delegateToHono,
      POST: delegateToHono,
      PUT: delegateToHono,
      PATCH: delegateToHono,
      DELETE: delegateToHono,
      OPTIONS: delegateToHono,
    },
  },
})
