import { useForm } from '@tanstack/react-form'
import { createFileRoute } from '@tanstack/react-router'
import { KeyRound, Save } from 'lucide-react'
import { z } from 'zod'
import {
  Field,
  extractFieldError,
  fieldInputClass,
  selectClass,
  toggleClass,
  useToast,
} from '@/components/ui'
import { useAuditLogs, useChangePassword, useSettings, useUpdateSettings } from '@/hooks/api'
import { formatDateTime } from '@/lib/format'
import { GlobalSettingsSchema, type GlobalSettings } from '@/lib/schemas'

export const Route = createFileRoute('/_app/settings')({
  component: SettingsPage,
})

const GlobalSettingsFormSchema = GlobalSettingsSchema.extend({
  zerosslEabKid: z.string(),
  zerosslEabHmacKey: z.string(),
})

const ChangePasswordFormSchema = z
  .object({
    currentPassword: z.string().min(1, '请输入当前密码'),
    newPassword: z.string().min(8, '新密码至少 8 位').max(128),
    confirmPassword: z.string().min(1, '请再次输入新密码'),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    path: ['confirmPassword'],
    message: '两次输入的新密码不一致',
  })

function GlobalSettingsForm(props: {
  initial: GlobalSettings
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const updateSettings = useUpdateSettings()

  const form = useForm({
    defaultValues: {
      ...props.initial,
      zerosslEabKid: props.initial.zerosslEabKid ?? '',
      zerosslEabHmacKey: props.initial.zerosslEabHmacKey ?? '',
    },
    validators: {
      onSubmit: GlobalSettingsFormSchema,
    },
    onSubmit: async ({ value }) => {
      try {
        const res = await updateSettings.mutateAsync(value)
        if (res.caddySync.ok) {
          props.onToast('设置已保存并同步到 Caddy')
        } else {
          props.onToast(`设置已保存，但 Caddy 同步失败: ${res.caddySync.error}`, 'error')
        }
      } catch (err) {
        props.onToast(err instanceof Error ? err.message : '保存失败', 'error')
      }
    },
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void form.handleSubmit()
      }}
      className="space-y-5"
    >
      <div className="card border border-base-300 bg-base-100 shadow-sm">
        <div className="card-body gap-3.5 p-5">
          <h2 className="card-title text-sm">Caddy 监听端口</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <form.Field name="defaultHttpPort">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field
                    label="默认 HTTP 端口"
                    hint="用于 HTTP → HTTPS 跳转与 HTTP-01 验证"
                    error={err}
                  >
                    <input
                      type="number"
                      className={fieldInputClass(Boolean(err))}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(Number(e.target.value))}
                      min={1}
                      max={65535}
                    />
                  </Field>
                )
              }}
            </form.Field>
            <form.Field name="defaultHttpsPort">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field
                    label="默认 HTTPS 端口"
                    hint="反代站点默认监听端口，可按站点覆盖"
                    error={err}
                  >
                    <input
                      type="number"
                      className={fieldInputClass(Boolean(err))}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(Number(e.target.value))}
                      min={1}
                      max={65535}
                    />
                  </Field>
                )
              }}
            </form.Field>
          </div>

          <form.Field name="enableHttpListener">
            {(field) => (
              <label className="flex cursor-pointer items-center justify-between rounded-box border border-base-300 bg-base-200/50 px-3.5 py-2.5 text-sm">
                <div>
                  <div className="font-medium">启用 HTTP 监听</div>
                  <div className="text-xs text-base-content/55">
                    关闭后仅保留 HTTPS，无法使用 HTTP-01 验证
                  </div>
                </div>
                <input
                  type="checkbox"
                  className={toggleClass}
                  checked={field.state.value}
                  onChange={(e) => field.handleChange(e.target.checked)}
                />
              </label>
            )}
          </form.Field>

          <form.Field name="caddyAdminUrl">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field label="Caddy Admin API 地址" hint="默认 http://127.0.0.1:2019" error={err}>
                  <input
                    className={fieldInputClass(Boolean(err))}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder="http://127.0.0.1:2019"
                  />
                </Field>
              )
            }}
          </form.Field>
        </div>
      </div>

      <div className="card border border-base-300 bg-base-100 shadow-sm">
        <div className="card-body gap-3.5 p-5">
          <h2 className="card-title text-sm">ACME 证书与 DDNS 参数</h2>
          <form.Field name="acmeEmail">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field label="联系邮箱" hint="CA 到期提醒邮件，强烈建议填写" error={err}>
                  <input
                    type="email"
                    className={fieldInputClass(Boolean(err))}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder="admin@example.com"
                  />
                </Field>
              )
            }}
          </form.Field>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <form.Field name="acmeDefaultCa">
              {(field) => (
                <Field label="默认 CA">
                  <select
                    className={selectClass}
                    value={field.state.value}
                    onChange={(e) =>
                      field.handleChange(e.target.value as GlobalSettings['acmeDefaultCa'])
                    }
                  >
                    <option value="letsencrypt">Let's Encrypt (正式)</option>
                    <option value="letsencrypt_staging">Let's Encrypt (测试)</option>
                    <option value="zerossl">ZeroSSL</option>
                  </select>
                </Field>
              )}
            </form.Field>
            <form.Field name="acmeRenewBeforeDays">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field label="提前续签天数" error={err}>
                    <input
                      type="number"
                      className={fieldInputClass(Boolean(err))}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(Number(e.target.value))}
                      min={1}
                      max={60}
                    />
                  </Field>
                )
              }}
            </form.Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <form.Field name="acmeDnsPropagationTimeoutSec">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field
                    label="DNS 传播等待上限 (秒)"
                    hint="DNS-01 TXT 生效检测超时"
                    error={err}
                  >
                    <input
                      type="number"
                      className={fieldInputClass(Boolean(err))}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(Number(e.target.value))}
                      min={15}
                      max={600}
                    />
                  </Field>
                )
              }}
            </form.Field>
            <form.Field name="acmeDnsPropagationDelaySec">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field
                    label="DNS 传播附加延迟 (秒)"
                    hint="解析生效较慢时可适当加大"
                    error={err}
                  >
                    <input
                      type="number"
                      className={fieldInputClass(Boolean(err))}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(Number(e.target.value))}
                      min={0}
                      max={120}
                    />
                  </Field>
                )
              }}
            </form.Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <form.Field name="zerosslEabKid">
              {(field) => (
                <Field label="ZeroSSL EAB KID" hint="仅 ZeroSSL 需要">
                  <input
                    className={fieldInputClass()}
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </Field>
              )}
            </form.Field>
            <form.Field name="zerosslEabHmacKey">
              {(field) => (
                <Field label="ZeroSSL EAB HMAC Key">
                  <input
                    className={fieldInputClass()}
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value)}
                    autoComplete="off"
                  />
                </Field>
              )}
            </form.Field>
          </div>

          <form.Field name="ddnsDefaultIntervalSec">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field label="DDNS 默认同步间隔 (秒)" error={err}>
                  <input
                    type="number"
                    className={fieldInputClass(Boolean(err))}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(Number(e.target.value))}
                    min={60}
                    max={86400}
                  />
                </Field>
              )
            }}
          </form.Field>

          <div className="card-actions pt-2">
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="btn btn-primary btn-sm gap-1.5"
                >
                  {isSubmitting ? (
                    <span className="loading loading-spinner loading-xs" />
                  ) : (
                    <Save size={14} />
                  )}
                  {isSubmitting ? '保存中…' : '保存设置'}
                </button>
              )}
            </form.Subscribe>
          </div>
        </div>
      </div>
    </form>
  )
}

function ChangePasswordSection(props: {
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const changePassword = useChangePassword()

  const form = useForm({
    defaultValues: {
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    },
    validators: {
      onSubmit: ChangePasswordFormSchema,
    },
    onSubmit: async ({ value }) => {
      try {
        await changePassword.mutateAsync({
          currentPassword: value.currentPassword,
          newPassword: value.newPassword,
        })
        props.onToast('密码修改成功，下次登录请使用新密码')
        form.reset()
      } catch (err) {
        props.onToast(err instanceof Error ? err.message : '修改失败', 'error')
      }
    },
  })

  return (
    <div className="card border border-base-300 bg-base-100 shadow-sm">
      <div className="card-body gap-3.5 p-5">
        <h2 className="card-title text-sm">
          <KeyRound size={15} />
          修改管理员密码
        </h2>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void form.handleSubmit()
          }}
          className="space-y-3.5"
        >
          <form.Field name="currentPassword">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field label="当前密码" required error={err}>
                  <input
                    type="password"
                    className={fieldInputClass(Boolean(err))}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    autoComplete="current-password"
                  />
                </Field>
              )
            }}
          </form.Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <form.Field name="newPassword">
              {(field) => {
                const err = field.state.meta.isTouched
                  ? extractFieldError(field.state.meta.errors)
                  : null
                return (
                  <Field label="新密码" required hint="至少 8 位" error={err}>
                    <input
                      type="password"
                      className={fieldInputClass(Boolean(err))}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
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
                  <Field label="确认新密码" required error={err}>
                    <input
                      type="password"
                      className={fieldInputClass(Boolean(err))}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      autoComplete="new-password"
                    />
                  </Field>
                )
              }}
            </form.Field>
          </div>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <button
                type="submit"
                disabled={isSubmitting}
                className="btn btn-outline btn-sm"
              >
                {isSubmitting ? <span className="loading loading-spinner loading-xs" /> : null}
                {isSubmitting ? '修改中…' : '修改密码'}
              </button>
            )}
          </form.Subscribe>
        </form>
      </div>
    </div>
  )
}

function SettingsPage() {
  const { show, element } = useToast()
  const { data: settingsData, isLoading } = useSettings()
  const { data: auditData } = useAuditLogs()

  if (isLoading || !settingsData?.settings) {
    return (
      <div className="flex justify-center py-16">
        <span className="loading loading-spinner loading-md text-primary" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {element}
      <div>
        <h1 className="text-2xl font-bold tracking-tight">系统设置</h1>
        <p className="mt-1 text-xs text-base-content/60">
          全局端口、ACME 证书参数、Caddy 管理地址与登录密码
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <GlobalSettingsForm
          key={JSON.stringify(settingsData.settings)}
          initial={settingsData.settings}
          onToast={show}
        />

        <div className="space-y-5">
          <ChangePasswordSection onToast={show} />

          <div className="card border border-base-300 bg-base-100 shadow-sm">
            <div className="card-body gap-3 p-5">
              <h2 className="card-title text-sm">操作审计日志</h2>
              <ul className="max-h-96 space-y-2 overflow-y-auto pr-1">
                {(auditData?.items ?? []).length === 0 ? (
                  <li className="py-6 text-center text-xs text-base-content/50">暂无记录</li>
                ) : (
                  (auditData?.items ?? []).map((log) => (
                    <li
                      key={log.id}
                      className="rounded-box border border-base-300 bg-base-200/50 px-3 py-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="badge badge-neutral badge-xs font-mono">
                          {log.action}
                        </span>
                        <span className="text-base-content/55">
                          {formatDateTime(log.createdAt)}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-base-content/80">{log.detail}</div>
                    </li>
                  ))
                )}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
