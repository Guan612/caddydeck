import { useEffect } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { AppShell } from '@/components/AppShell'
import { useAuthStatus } from '@/hooks/api'

export const Route = createFileRoute('/_app')({
  component: AuthenticatedLayout,
})

function AuthenticatedLayout() {
  const navigate = useNavigate()
  const { data: status, isLoading } = useAuthStatus()

  useEffect(() => {
    if (isLoading || !status) return
    if (!status.initialized) {
      void navigate({ to: '/setup', replace: true })
    } else if (!status.authenticated) {
      void navigate({ to: '/login', replace: true })
    }
  }, [isLoading, status, navigate])

  if (isLoading || !status || !status.initialized || !status.authenticated) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-base-200">
        <span className="loading loading-spinner loading-md text-primary" />
        <span className="text-sm text-base-content/60">正在验证管理员会话…</span>
      </div>
    )
  }

  return <AppShell />
}
