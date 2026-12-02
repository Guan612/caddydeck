import { useEffect } from 'react'
import { useForm } from '@tanstack/react-form'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { LogIn, ServerCog } from 'lucide-react'
import { z } from 'zod'
import { Field, extractFieldError, fieldInputClass, useToast } from '@/components/ui'
import { apiRequest } from '@/lib/api'
import { authClient } from '@/lib/auth-client'

export const Route = createFileRoute('/login')({
  component: LoginPage,
})

const LoginFormSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名或邮箱'),
  password: z.string().min(1, '请输入密码'),
})

function LoginPage() {
  const router = useRouter()
  const { show, element } = useToast()

  useEffect(() => {
    apiRequest<{ initialized: boolean; authenticated: boolean }>('/api/auth/me')
      .then((status) => {
        if (!status.initialized) {
          void router.navigate({ to: '/setup' })
        } else if (status.authenticated) {
          void router.navigate({ to: '/' })
        }
      })
      .catch(() => {})
  }, [router])

  const form = useForm({
    defaultValues: {
      username: '',
      password: '',
    },
    validators: {
      onSubmit: LoginFormSchema,
    },
    onSubmit: async ({ value }) => {
      try {
        const identifier = value.username.trim()
        const res = identifier.includes('@')
          ? await authClient.signIn.email({ email: identifier, password: value.password })
          : await authClient.signIn.username({ username: identifier, password: value.password })
        if (res.error) {
          show(res.error.message || '用户名或密码错误', 'error')
          return
        }
        window.location.href = '/'
      } catch (err) {
        show(err instanceof Error ? err.message : '登录失败', 'error')
      }
    },
  })

  return (
    <div className="hero min-h-screen bg-base-200 p-4">
      {element}
      <div className="card w-full max-w-sm border border-base-300 bg-base-100 shadow-2xl">
        <div className="card-body gap-5">
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-content shadow">
              <ServerCog size={24} />
            </div>
            <div>
              <h1 className="text-lg font-bold">DDNS Proxy Dashboard</h1>
              <p className="mt-1 text-xs text-base-content/60">请输入管理员账号登录控制面板</p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              e.stopPropagation()
              void form.handleSubmit()
            }}
            className="space-y-3"
          >
            <form.Field name="username">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field label="用户名 / 邮箱" required error={err}>
                    <input
                      className={fieldInputClass(Boolean(err))}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      autoComplete="username"
                    />
                  </Field>
                )
              }}
            </form.Field>

            <form.Field name="password">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field label="密码" required error={err}>
                    <input
                      className={fieldInputClass(Boolean(err))}
                      type="password"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      autoComplete="current-password"
                    />
                  </Field>
                )
              }}
            </form.Field>

            <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting]}>
              {([canSubmit, isSubmitting]) => (
                <button
                  type="submit"
                  disabled={!canSubmit || isSubmitting}
                  className="btn btn-primary mt-2 w-full gap-2"
                >
                  {isSubmitting ? (
                    <span className="loading loading-spinner loading-xs" />
                  ) : (
                    <LogIn size={16} />
                  )}
                  {isSubmitting ? '登录中…' : '登录'}
                </button>
              )}
            </form.Subscribe>
          </form>
        </div>
      </div>
    </div>
  )
}
