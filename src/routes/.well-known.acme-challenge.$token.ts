import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/.well-known/acme-challenge/$token')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { getHonoApp } = await import('@/server/app')
        return getHonoApp().fetch(request)
      },
    },
  },
})
