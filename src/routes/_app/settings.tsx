import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { createFileRoute } from '@tanstack/react-router'
import { ArrowUpCircle, ExternalLink, KeyRound, RefreshCw, Save } from 'lucide-react'
import { z } from 'zod'
import {
  ConfirmModal,
  Field,
  extractFieldError,
  fieldInputClass,
  selectClass,
  toggleClass,
  useToast,
} from '@/components/ui'
import {
  useApplyUpdate,
  useAuditLogs,
  useChangePassword,
  useRefreshUpdateCheck,
  useSettings,
  useUpdateCheck,
  useUpdateSettings,
} from '@/hooks/api'
import { formatDateTime } from '@/lib/format'
import {
  GlobalSettingsSchema,
  type GlobalSettings,
  type GlobalSettingsDTO,
} from '@/lib/schemas'

export const Route = createFileRoute('/_app/settings')({
  component: SettingsPage,
})

const GlobalSettingsFormSchema = GlobalSettingsSchema.extend({
  zerosslEabKid: z.string(),
  zerosslEabHmacKey: z.string(),
})

function isSafeHttpsUrl(url: string | null | undefined): url is string {
  if (!url) return false
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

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
  initial: GlobalSettingsDTO
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const updateSettings = useUpdateSettings()
  const [clearHmacKey, setClearHmacKey] = useState(false)

  const form = useForm({
    defaultValues: {
      defaultHttpPort: props.initial.defaultHttpPort,
      defaultHttpsPort: props.initial.defaultHttpsPort,
      enableHttpListener: props.initial.enableHttpListener,
      caddyAdminUrl: props.initial.caddyAdminUrl,
      acmeEmail: props.initial.acmeEmail,
      acmeDefaultCa: props.initial.acmeDefaultCa,
      acmeRenewBeforeDays: props.initial.acmeRenewBeforeDays,
      acmeDnsPropagationTimeoutSec: props.initial.acmeDnsPropagationTimeoutSec,
      acmeDnsPropagationDelaySec: props.initial.acmeDnsPropagationDelaySec,
      ddnsDefaultIntervalSec: props.initial.ddnsDefaultIntervalSec,
      zerosslEabKid: props.initial.zerosslEabKid ?? '',
      zerosslEabHmacKey: '',
    },
    validators: {
      onSubmit: GlobalSettingsFormSchema,
    },
    onSubmit: async ({ value }) => {
      try {
        const res = await updateSettings.mutateAsync({
          ...value,
          zerosslEabHmacKey: value.zerosslEabHmacKey.trim() || undefined,
          clearZerosslEabHmacKey: clearHmacKey || undefined,
        })
        setClearHmacKey(false)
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
                <Field
                  label="ZeroSSL EAB HMAC Key"
                  hint={
                    props.initial.hasZerosslEabHmacKey
                      ? `已加密保存 (${props.initial.zerosslEabHmacKeyMasked})，留空则保持不变`
                      : '仅 ZeroSSL 需要，将使用 AES-256-GCM 加密存储'
                  }
                >
                  <div className="space-y-1.5">
                    <input
                      type="password"
                      className={fieldInputClass()}
                      value={field.state.value}
                      onChange={(e) => {
                        field.handleChange(e.target.value)
                        if (e.target.value.trim()) setClearHmacKey(false)
                      }}
                      placeholder={
                        props.initial.hasZerosslEabHmacKey
                          ? '留空保留当前密钥，或输入新密钥覆盖'
                          : '请输入 ZeroSSL EAB HMAC Key'
                      }
                      autoComplete="new-password"
                    />
                    {props.initial.hasZerosslEabHmacKey ? (
                      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-base-content/65">
                        <input
                          type="checkbox"
                          className="checkbox checkbox-xs"
                          checked={clearHmacKey}
                          onChange={(e) => {
                            setClearHmacKey(e.target.checked)
                            if (e.target.checked) field.handleChange('')
                          }}
                        />
                        清空已保存的 HMAC Key
                      </label>
                    ) : null}
                  </div>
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

function SystemUpdateSection(props: {
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const { data: info, isLoading } = useUpdateCheck()
  const refreshUpdate = useRefreshUpdateCheck()
  const applyUpdate = useApplyUpdate()
  const [ghProxy, setGhProxy] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [restartingTo, setRestartingTo] = useState<string | null>(null)

  const handleCheck = async () => {
    try {
      const res = await refreshUpdate.mutateAsync()
      if (res.error) {
        props.onToast(`检查更新失败: ${res.error}`, 'error')
      } else if (res.hasUpdate && res.latestVersion) {
        props.onToast(`发现新版本 v${res.latestVersion}`)
      } else {
        props.onToast(`当前已是最新版本 (v${res.currentVersion})`)
      }
    } catch (err) {
      props.onToast(err instanceof Error ? err.message : '检查更新失败', 'error')
    }
  }

  const handleSelfUpdate = async () => {
    try {
      const res = await applyUpdate.mutateAsync({ ghProxy: ghProxy.trim() || undefined })
      setConfirmOpen(false)
      setRestartingTo(res.version)
      props.onToast(`新版本 v${res.version} 已下载替换，正在重启服务…`)

      // Poll /api/health until the restarted process comes back online with the new version
      const deadline = Date.now() + 60_000
      const poll = async () => {
        if (Date.now() > deadline) {
          setRestartingTo(null)
          props.onToast('等待服务重启超时，请手动刷新页面或查看 systemd 日志', 'error')
          return
        }
        try {
          const r = await fetch('/api/health', { cache: 'no-store' })
          if (r.ok) {
            const payload = (await r.json()) as { version?: string; uptimeSec?: number }
            if (payload.version === res.version || (payload.uptimeSec ?? 99) < 10) {
              window.location.reload()
              return
            }
          }
        } catch {
          // expected while service is restarting
        }
        window.setTimeout(() => void poll(), 1500)
      }
      window.setTimeout(() => void poll(), 2000)
    } catch (err) {
      setConfirmOpen(false)
      props.onToast(err instanceof Error ? err.message : '在线升级失败', 'error')
    }
  }

  const manualUpgradeCmd = info
    ? ghProxy.trim()
      ? `curl -fsSL ${ghProxy.trim().replace(/\/+$/, '')}/https://raw.githubusercontent.com/${info.repo}/main/deploy/install.sh | sudo GH_PROXY=${ghProxy.trim().replace(/\/+$/, '')}/ bash`
      : `curl -fsSL https://raw.githubusercontent.com/${info.repo}/main/deploy/install.sh | sudo bash`
    : ''

  return (
    <div className="card border border-base-300 bg-base-100 shadow-sm">
      <div className="card-body gap-3.5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="card-title text-sm">
            <ArrowUpCircle size={16} className="text-primary" />
            版本与在线更新
          </h2>
          <button
            type="button"
            onClick={handleCheck}
            disabled={refreshUpdate.isPending || restartingTo !== null}
            className="btn btn-outline btn-xs gap-1.5"
          >
            <RefreshCw size={12} className={refreshUpdate.isPending ? 'animate-spin' : ''} />
            检查更新
          </button>
        </div>

        {restartingTo ? (
          <div role="alert" className="alert alert-info alert-soft text-xs">
            <span className="loading loading-spinner loading-xs" />
            <span>
              正在切换至 v{restartingTo} 并重启服务（数据库结构将自动迁移），完成后页面会自动刷新…
            </span>
          </div>
        ) : null}

        {isLoading || !info ? (
          <div className="flex items-center gap-2 text-xs text-base-content/60">
            <span className="loading loading-spinner loading-xs" />
            正在获取版本信息…
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 rounded-box bg-base-200/50 p-3 text-xs">
              <div>
                <div className="text-base-content/55">当前版本</div>
                <div className="mt-0.5 font-mono text-sm font-semibold">v{info.currentVersion}</div>
              </div>
              <div>
                <div className="text-base-content/55">最新版本</div>
                <div className="mt-0.5 flex items-center gap-2">
                  <span className="font-mono text-sm font-semibold">
                    {info.latestVersion ? `v${info.latestVersion}` : '未知'}
                  </span>
                  {info.hasUpdate ? (
                    <span className="badge badge-warning badge-soft badge-xs">有更新</span>
                  ) : !info.error ? (
                    <span className="badge badge-success badge-soft badge-xs">最新</span>
                  ) : null}
                </div>
              </div>
            </div>

            {info.error ? (
              <div role="alert" className="alert alert-warning alert-soft py-2 text-xs">
                无法连接 GitHub Releases：{info.error}
              </div>
            ) : null}

            {info.hasUpdate && info.releaseNotes ? (
              <div className="max-h-32 overflow-y-auto rounded-box border border-base-300 bg-base-200/40 p-3 text-xs whitespace-pre-wrap text-base-content/80">
                {info.releaseNotes}
              </div>
            ) : null}

            <Field
              label="GitHub 下载加速镜像（可选）"
              hint="国内服务器可填如 https://gh-proxy.com/ 用于加速二进制下载"
            >
              <input
                className={fieldInputClass()}
                value={ghProxy}
                onChange={(e) => setGhProxy(e.target.value)}
                placeholder="https://gh-proxy.com/"
              />
            </Field>

            <div className="flex flex-wrap items-center gap-2">
              {info.hasUpdate && info.canSelfUpdate ? (
                <button
                  type="button"
                  onClick={() => setConfirmOpen(true)}
                  disabled={applyUpdate.isPending || restartingTo !== null}
                  className="btn btn-primary btn-sm gap-1.5"
                >
                  <ArrowUpCircle size={14} />
                  一键升级至 v{info.latestVersion}
                </button>
              ) : null}

              {isSafeHttpsUrl(info.releaseUrl) ? (
                <a
                  href={info.releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-ghost btn-sm gap-1.5"
                >
                  <ExternalLink size={14} />
                  查看 Release 说明
                </a>
              ) : null}
            </div>

            {manualUpgradeCmd ? (
              <Field
                label="命令行升级脚本"
                hint="点击下方命令框自动全选，手动复制后在服务器终端执行（或直接运行 caddydeck upgrade）"
              >
                <input
                  type="text"
                  readOnly
                  value={manualUpgradeCmd}
                  onFocus={(e) => e.currentTarget.select()}
                  onClick={(e) => e.currentTarget.select()}
                  className="input input-sm w-full bg-base-200/70 font-mono text-xs select-all"
                />
              </Field>
            ) : null}

            {info.hasUpdate && !info.canSelfUpdate ? (
              <div className="text-xs text-base-content/55">
                当前非 Linux 单文件二进制运行模式（如 Docker / 本地开发），请使用上方命令行脚本或重新拉取镜像升级。
              </div>
            ) : null}
          </>
        )}
      </div>

      <ConfirmModal
        open={confirmOpen}
        title={`确认在线升级至 v${info?.latestVersion ?? ''}`}
        message="将自动下载新版本 Linux 单文件二进制、校验 SHA256 与 ELF 头、原子替换并重启面板（数据库会在迁移前自动备份，现有配置与证书完整保留）。是否继续？"
        confirmText="立即升级并重启"
        loading={applyUpdate.isPending}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleSelfUpdate()}
      />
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
          <SystemUpdateSection onToast={show} />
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
