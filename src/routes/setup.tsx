import { useEffect } from 'react'
import { useForm } from '@tanstack/react-form'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { ServerCog } from 'lucide-react'
import { z } from 'zod'
import { Field, extractFieldError, fieldInputClass, useToast } from '@/components/ui'
import { apiRequest } from '@/lib/api'

export const Route = createFileRoute('/setup')({
  component: SetupPage,
})

const SetupFormSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3, '用户名至少 3 个字符')
      .max(40, '用户名最多 40 个字符')
      .regex(/^[a-zA-Z0-9_.-]+$/, '仅支持字母、数字、下划线、点或连字符'),
    password: z.string().min(8, '密码至少 8 位').max(128),
    confirmPassword: z.string().min(1, '请再次输入密码'),
    acmeEmail: z.union([z.literal(''), z.string().email('邮箱格式不正确')]),
  })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: '两次输入的密码不一致',
  })

function SetupPage() {
  const router = useRouter()
  const { show, element } = useToast()

  useEffect(() => {
    apiRequest<{ initialized: boolean }>('/api/auth/me')
      .then((status) => {
        if (status.initialized) {
          void router.navigate({ to: '/login' })
        }
      })
      .catch(() => {})
  }, [router])

  const form = useForm({
    defaultValues: {
      username: 'admin',
      password: '',
      confirmPassword: '',
      acmeEmail: '',
    },
    validators: {
      onSubmit: SetupFormSchema,
    },
    onSubmit: async ({ value }) => {
      try {
        await apiRequest<{ initialized: boolean }>('/api/auth/setup', {
          method: 'POST',
          body: {
            username: value.username.trim(),
            password: value.password,
            acmeEmail: value.acmeEmail.trim() || undefined,
          },
        })
        show('初始化成功，即将进入控制台…')
        window.location.href = '/'
      } catch (err) {
        show(err instanceof Error ? err.message : '初始化失败', 'error')
      }
    },
  })

  return (
    <div className="hero min-h-screen bg-base-200 p-4">
      {element}
      <div className="card w-full max-w-md border border-base-300 bg-base-100 shadow-2xl">
        <div className="card-body gap-5">
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-content shadow">
              <ServerCog size={24} />
            </div>
            <div>
              <h1 className="text-lg font-bold">初始化控制面板</h1>
              <p className="mt-1 text-xs text-base-content/60">
                首次部署请创建管理员账号，该账号用于管理 DDNS、反向代理与 SSL 证书
              </p>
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
                  <Field
                    label="管理员用户名"
                    required
                    hint="3-40 个字符，支持字母、数字、下划线、点或连字符"
                    error={err}
                  >
                    <input
                      className={fieldInputClass(Boolean(err))}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      placeholder="admin"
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
                  <Field label="登录密码" required hint="至少 8 位字符" error={err}>
                    <input
                      className={fieldInputClass(Boolean(err))}
                      type="password"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      placeholder="请输入强密码"
                      autoComplete="new-password"
                    />
                  </Field>
                )
              }}
            </form.Field>

            <form.Field name="confirmPassword">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field label="确认密码" required error={err}>
                    <input
                      className={fieldInputClass(Boolean(err))}
                      type="password"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      autoComplete="new-password"
                    />
                  </Field>
                )
              }}
            </form.Field>

            <form.Field name="acmeEmail">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field
                    label="ACME 证书联系邮箱（可选）"
                    hint="用于 Let's Encrypt / ZeroSSL 到期提醒，可稍后在系统设置中修改"
                    error={err}
                  >
                    <input
                      className={fieldInputClass(Boolean(err))}
                      type="email"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      placeholder="admin@example.com"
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
                  className="btn btn-primary mt-2 w-full"
                >
                  {isSubmitting ? <span className="loading loading-spinner loading-xs" /> : null}
                  {isSubmitting ? '正在初始化…' : '完成初始化'}
                </button>
              )}
            </form.Subscribe>
          </form>
        </div>
      </div>
    </div>
  )
}
