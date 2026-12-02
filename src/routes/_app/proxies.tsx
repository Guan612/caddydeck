import { useMemo, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { createFileRoute } from '@tanstack/react-router'
import { Braces, Pencil, Play, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { z } from 'zod'
import {
  ConfirmModal,
  Field,
  Modal,
  extractFieldError,
  fieldInputClass,
  fieldSelectClass,
  fieldTextareaClass,
  inputClass,
  selectClass,
  toggleClass,
  useToast,
} from '@/components/ui'
import {
  useCaddyPreview,
  useCaddyReload,
  useCertificates,
  useCreateProxyHost,
  useDeleteProxyHost,
  useProxyHosts,
  useSettings,
  useUpdateProxyHost,
} from '@/hooks/api'
import type { ProxyHostDTO } from '@/lib/schemas'

export const Route = createFileRoute('/_app/proxies')({
  component: ProxiesPage,
})

interface HeaderInput {
  direction: 'request' | 'response'
  name: string
  value: string
}

interface BasicAuthInput {
  username: string
  password: string
}

interface FormValues {
  name: string
  domains: string
  listenPort: number | null
  httpPort: number | null
  upstreams: string
  enableHttps: boolean
  forceHttps: boolean
  certificateId: string
  sseEnabled: boolean
  upstreamTlsSkipVerify: boolean
  customHeaders: HeaderInput[]
  basicAuthEnabled: boolean
  basicAuthUsers: BasicAuthInput[]
  ipAclMode: 'none' | 'allow' | 'deny'
  ipAclRules: string
  enabled: boolean
}

const DomainLine = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, '存在无效域名')
const UpstreamLine = z
  .string()
  .trim()
  .refine((value) => {
    try {
      const normalized = /^https?:\/\//i.test(value) ? value : `http://${value}`
      return Boolean(new URL(normalized).hostname)
    } catch {
      return false
    }
  }, '存在无效上游地址')
const IpLine = z
  .string()
  .trim()
  .regex(/^([0-9a-fA-F:.]+)(\/\d{1,3})?$/, '存在无效 IP/CIDR')

const ProxyFormSchema = z
  .object({
    name: z.string().trim().min(1, '请输入站点名称').max(100),
    domains: z.string(),
    listenPort: z.number().int().min(1).max(65535).nullable(),
    httpPort: z.number().int().min(1).max(65535).nullable(),
    upstreams: z.string(),
    enableHttps: z.boolean(),
    forceHttps: z.boolean(),
    certificateId: z.string(),
    sseEnabled: z.boolean(),
    upstreamTlsSkipVerify: z.boolean(),
    customHeaders: z.array(
      z.object({
        direction: z.enum(['request', 'response']),
        name: z.string(),
        value: z.string(),
      }),
    ),
    basicAuthEnabled: z.boolean(),
    basicAuthUsers: z.array(
      z.object({
        username: z.string(),
        password: z.string(),
      }),
    ),
    ipAclMode: z.enum(['none', 'allow', 'deny']),
    ipAclRules: z.string(),
    enabled: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const domainLines = v.domains
      .split('\n')
      .map((d) => d.trim())
      .filter(Boolean)
    if (domainLines.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['domains'],
        message: '请至少填写一个访问域名',
      })
    } else {
      for (const line of domainLines) {
        if (!DomainLine.safeParse(line).success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['domains'],
            message: `无效域名: ${line}`,
          })
          break
        }
      }
    }

    const upstreamLines = v.upstreams
      .split('\n')
      .map((u) => u.trim())
      .filter(Boolean)
    if (upstreamLines.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['upstreams'],
        message: '请至少填写一个上游地址',
      })
    } else {
      for (const line of upstreamLines) {
        if (!UpstreamLine.safeParse(line).success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['upstreams'],
            message: `无效上游地址: ${line}`,
          })
          break
        }
      }
    }

    if (v.basicAuthEnabled) {
      for (const user of v.basicAuthUsers) {
        if (!user.username.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['basicAuthUsers'],
            message: 'Basic Auth 用户名不能为空',
          })
          break
        }
      }
    }

    if (v.ipAclMode !== 'none') {
      const lines = v.ipAclRules
        .split(/[\n,]/)
        .map((r) => r.trim())
        .filter(Boolean)
      if (lines.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ipAclRules'],
          message: '请至少填写一个 IP 或 CIDR 网段',
        })
      } else {
        for (const line of lines) {
          if (!IpLine.safeParse(line).success) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['ipAclRules'],
              message: `无效 IP/CIDR: ${line}`,
            })
            break
          }
        }
      }
    }
  })

function ProxyFormModal(props: {
  editing: ProxyHostDTO | null
  activeCerts: Array<{ id: string; name: string; domains: string[] }>
  defaultHttpsPort: number
  defaultHttpPort: number
  onClose: () => void
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const createHost = useCreateProxyHost()
  const updateHost = useUpdateProxyHost()
  const isEdit = props.editing !== null

  const form = useForm({
    defaultValues: {
      name: props.editing?.name ?? '',
      domains: props.editing?.domains.join('\n') ?? '',
      listenPort: props.editing?.listenPort ?? null,
      httpPort: props.editing?.httpPort ?? null,
      upstreams: props.editing?.upstreams.join('\n') ?? '',
      enableHttps: props.editing?.enableHttps ?? true,
      forceHttps: props.editing?.forceHttps ?? true,
      certificateId: props.editing?.certificateId ?? '',
      sseEnabled: props.editing?.sseEnabled ?? false,
      upstreamTlsSkipVerify: props.editing?.upstreamTlsSkipVerify ?? false,
      customHeaders: props.editing?.customHeaders.length
        ? props.editing.customHeaders.map((h) => ({ ...h }))
        : [],
      basicAuthEnabled: props.editing?.basicAuthEnabled ?? false,
      basicAuthUsers: props.editing?.basicAuthUsernames.length
        ? props.editing.basicAuthUsernames.map((u) => ({ username: u, password: '' }))
        : [{ username: '', password: '' }],
      ipAclMode: props.editing?.ipAclMode ?? ('none' as const),
      ipAclRules: props.editing?.ipAclRules.join('\n') ?? '',
      enabled: props.editing?.enabled ?? true,
    } as FormValues,
    validators: {
      onSubmit: ProxyFormSchema,
    },
    onSubmit: async ({ value }) => {
      const payload = {
        name: value.name.trim(),
        domains: value.domains
          .split('\n')
          .map((d) => d.trim().toLowerCase())
          .filter(Boolean),
        listenPort: value.listenPort,
        httpPort: value.httpPort,
        upstreams: value.upstreams
          .split('\n')
          .map((u) => u.trim())
          .filter(Boolean),
        enableHttps: value.enableHttps,
        forceHttps: value.enableHttps ? value.forceHttps : false,
        certificateId: value.certificateId === '' ? null : value.certificateId,
        websocketEnabled: true,
        sseEnabled: value.sseEnabled,
        upstreamTlsSkipVerify: value.upstreamTlsSkipVerify,
        customHeaders: value.customHeaders
          .filter((h) => h.name.trim() !== '')
          .map((h) => ({ direction: h.direction, name: h.name.trim(), value: h.value })),
        basicAuthEnabled: value.basicAuthEnabled,
        basicAuthUsers: value.basicAuthUsers
          .filter((u) => u.username.trim() !== '')
          .map((u) => ({
            username: u.username.trim(),
            ...(u.password !== '' ? { password: u.password } : {}),
          })),
        ipAclMode: value.ipAclMode,
        ipAclRules:
          value.ipAclMode === 'none'
            ? []
            : value.ipAclRules
                .split(/[\n,]/)
                .map((r) => r.trim())
                .filter(Boolean),
        enabled: value.enabled,
      }
      try {
        if (props.editing) {
          const res = await updateHost.mutateAsync({ id: props.editing.id, body: payload })
          if (!res.caddySync.ok) {
            props.onToast(`已保存，但 Caddy 同步失败: ${res.caddySync.error}`, 'error')
          } else {
            props.onToast('站点已更新并同步到 Caddy')
          }
        } else {
          const res = await createHost.mutateAsync(payload)
          if (!res.caddySync.ok) {
            props.onToast(`已创建，但 Caddy 同步失败: ${res.caddySync.error}`, 'error')
          } else {
            props.onToast('站点已创建并同步到 Caddy')
          }
        }
        props.onClose()
      } catch (err) {
        props.onToast(err instanceof Error ? err.message : '保存失败', 'error')
      }
    },
  })

  return (
    <Modal
      open
      title={isEdit ? '编辑反向代理站点' : '新建反向代理站点'}
      onClose={props.onClose}
      width="max-w-2xl"
      footer={
        <>
          <button type="button" onClick={props.onClose} className="btn btn-ghost btn-sm">
            取消
          </button>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <button
                type="submit"
                form="proxy-form"
                disabled={isSubmitting}
                className="btn btn-primary btn-sm"
              >
                {isSubmitting ? <span className="loading loading-spinner loading-xs" /> : null}
                {isSubmitting ? '保存中…' : '保存并同步 Caddy'}
              </button>
            )}
          </form.Subscribe>
        </>
      }
    >
      <form
        id="proxy-form"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void form.handleSubmit()
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <form.Field name="name">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field label="站点名称" required error={err}>
                  <input
                    className={fieldInputClass(Boolean(err))}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder="Home Assistant"
                  />
                </Field>
              )
            }}
          </form.Field>
          <form.Field name="listenPort">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field
                  label="监听端口"
                  hint={`留空使用默认 HTTPS ${props.defaultHttpsPort} 端口`}
                  error={err}
                >
                  <input
                    type="number"
                    className={fieldInputClass(Boolean(err))}
                    value={field.state.value ?? ''}
                    onBlur={field.handleBlur}
                    onChange={(e) =>
                      field.handleChange(e.target.value === '' ? null : Number(e.target.value))
                    }
                    placeholder="默认"
                    min={1}
                    max={65535}
                  />
                </Field>
              )
            }}
          </form.Field>
        </div>

        <form.Field name="domains">
          {(field) => {
            const err = field.state.meta.isTouched
              ? extractFieldError(field.state.meta.errors)
              : null
            return (
              <Field
                label="访问域名"
                required
                hint="每行一个；需与已签发证书的域名匹配（支持泛域名解析）"
                error={err}
              >
                <textarea
                  className={`${fieldTextareaClass(Boolean(err))} min-h-16 font-mono`}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder="home.example.com"
                />
              </Field>
            )
          }}
        </form.Field>

        <form.Field name="upstreams">
          {(field) => {
            const err = field.state.meta.isTouched
              ? extractFieldError(field.state.meta.errors)
              : null
            return (
              <Field
                label="上游服务地址"
                required
                hint="每行一个；支持 http(s)://host:port，多行自动负载均衡"
                error={err}
              >
                <textarea
                  className={`${fieldTextareaClass(Boolean(err))} min-h-16 font-mono`}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder="http://127.0.0.1:8123"
                />
              </Field>
            )
          }}
        </form.Field>

        <div className="grid grid-cols-3 gap-3 rounded-box border border-base-300 bg-base-200/60 p-3">
          <form.Field name="enableHttps">
            {(field) => (
              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium">
                <span>启用 HTTPS</span>
                <input
                  type="checkbox"
                  className={toggleClass}
                  checked={field.state.value}
                  onChange={(e) => field.handleChange(e.target.checked)}
                />
              </label>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.values.enableHttps}>
            {(enableHttps) => (
              <form.Field name="forceHttps">
                {(field) => (
                  <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium">
                    <span>强制 HTTPS</span>
                    <input
                      type="checkbox"
                      className={toggleClass}
                      checked={field.state.value}
                      disabled={!enableHttps}
                      onChange={(e) => field.handleChange(e.target.checked)}
                    />
                  </label>
                )}
              </form.Field>
            )}
          </form.Subscribe>
          <form.Field name="upstreamTlsSkipVerify">
            {(field) => (
              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium">
                <span>跳过上游 TLS</span>
                <input
                  type="checkbox"
                  className={toggleClass}
                  checked={field.state.value}
                  onChange={(e) => field.handleChange(e.target.checked)}
                />
              </label>
            )}
          </form.Field>
        </div>

        <form.Subscribe selector={(s) => s.values.enableHttps}>
          {(enableHttps) =>
            enableHttps ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <form.Field name="certificateId">
                  {(field) => (
                    <Field label="绑定证书" hint="留空则自动按域名匹配已托管证书（支持泛域名）">
                      <select
                        className={fieldSelectClass()}
                        value={field.state.value}
                        onChange={(e) => field.handleChange(e.target.value)}
                      >
                        <option value="">自动匹配</option>
                        {props.activeCerts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.domains.join(', ')})
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                </form.Field>
                <form.Field name="httpPort">
                  {(field) => {
                    const err = field.state.meta.isTouched
                      ? extractFieldError(field.state.meta.errors)
                      : null
                    return (
                      <Field
                        label="HTTP 跳转来源端口"
                        hint={`留空使用默认 ${props.defaultHttpPort} 端口`}
                        error={err}
                      >
                        <input
                          type="number"
                          className={fieldInputClass(Boolean(err))}
                          value={field.state.value ?? ''}
                          onBlur={field.handleBlur}
                          onChange={(e) =>
                            field.handleChange(e.target.value === '' ? null : Number(e.target.value))
                          }
                          placeholder="默认"
                          min={1}
                          max={65535}
                        />
                      </Field>
                    )
                  }}
                </form.Field>
              </div>
            ) : null
          }
        </form.Subscribe>

        <div className="grid grid-cols-2 gap-3 rounded-box border border-base-300 bg-base-200/60 p-3">
          <form.Field name="sseEnabled">
            {(field) => (
              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium">
                <span>SSE 流式转发（禁用缓冲）</span>
                <input
                  type="checkbox"
                  className={toggleClass}
                  checked={field.state.value}
                  onChange={(e) => field.handleChange(e.target.checked)}
                />
              </label>
            )}
          </form.Field>
          <form.Field name="enabled">
            {(field) => (
              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium">
                <span>启用站点</span>
                <input
                  type="checkbox"
                  className={toggleClass}
                  checked={field.state.value}
                  onChange={(e) => field.handleChange(e.target.checked)}
                />
              </label>
            )}
          </form.Field>
        </div>

        {/* Basic Auth */}
        <fieldset className="fieldset rounded-box border border-base-300 bg-base-200/30 p-3.5">
          <legend className="fieldset-legend px-1 text-xs">Basic Auth 认证</legend>
          <form.Field name="basicAuthEnabled">
            {(field) => (
              <label className="mb-2 flex cursor-pointer items-center gap-2.5 text-sm">
                <input
                  type="checkbox"
                  className={toggleClass}
                  checked={field.state.value}
                  onChange={(e) => field.handleChange(e.target.checked)}
                />
                启用 Basic Auth
              </label>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.values.basicAuthEnabled}>
            {(basicAuthEnabled) =>
              basicAuthEnabled ? (
                <form.Field name="basicAuthUsers" mode="array">
                  {(arrayField) => {
                    const err = arrayField.state.meta.isTouched
                      ? extractFieldError(arrayField.state.meta.errors)
                      : null
                    return (
                      <div className="space-y-2">
                        {arrayField.state.value.map((_, idx) => (
                          <div key={idx} className="flex gap-2">
                            <form.Field name={`basicAuthUsers[${idx}].username`}>
                              {(field) => (
                                <input
                                  className={inputClass}
                                  value={field.state.value}
                                  onChange={(e) => field.handleChange(e.target.value)}
                                  placeholder="用户名"
                                />
                              )}
                            </form.Field>
                            <form.Field name={`basicAuthUsers[${idx}].password`}>
                              {(field) => (
                                <input
                                  className={inputClass}
                                  type="password"
                                  value={field.state.value}
                                  onChange={(e) => field.handleChange(e.target.value)}
                                  placeholder={isEdit ? '留空保持原密码' : '密码'}
                                />
                              )}
                            </form.Field>
                            <button
                              type="button"
                              onClick={() => arrayField.removeValue(idx)}
                              className="btn btn-ghost btn-sm btn-square text-base-content/50 hover:text-error"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                        <button
                          type="button"
                          onClick={() => arrayField.pushValue({ username: '', password: '' })}
                          className="btn btn-ghost btn-xs gap-1 text-primary"
                        >
                          <Plus size={13} /> 添加用户
                        </button>
                        {err ? <p className="text-xs text-error">{err}</p> : null}
                      </div>
                    )
                  }}
                </form.Field>
              ) : null
            }
          </form.Subscribe>
        </fieldset>

        {/* IP ACL */}
        <fieldset className="fieldset rounded-box border border-base-300 bg-base-200/30 p-3.5">
          <legend className="fieldset-legend px-1 text-xs">IP 访问控制</legend>
          <form.Field name="ipAclMode">
            {(field) => (
              <select
                className={selectClass}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value as 'none' | 'allow' | 'deny')}
              >
                <option value="none">不启用</option>
                <option value="allow">白名单模式（仅允许列表内 IP）</option>
                <option value="deny">黑名单模式（拒绝列表内 IP）</option>
              </select>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.values.ipAclMode}>
            {(ipAclMode) =>
              ipAclMode !== 'none' ? (
                <div className="mt-2">
                  <form.Field name="ipAclRules">
                    {(field) => {
                      const err = field.state.meta.isTouched
                        ? extractFieldError(field.state.meta.errors)
                        : null
                      return (
                        <Field
                          label="IP / CIDR 列表"
                          hint="每行一个，支持 IPv4/IPv6 与网段，如 192.168.1.0/24、240e::/20"
                          error={err}
                        >
                          <textarea
                            className={`${fieldTextareaClass(Boolean(err))} min-h-16 font-mono`}
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                            placeholder={'192.168.1.0/24\n240e:1234::/32'}
                          />
                        </Field>
                      )
                    }}
                  </form.Field>
                </div>
              ) : null
            }
          </form.Subscribe>
        </fieldset>

        {/* Custom Headers */}
        <fieldset className="fieldset rounded-box border border-base-300 bg-base-200/30 p-3.5">
          <legend className="fieldset-legend px-1 text-xs">自定义请求 / 响应头</legend>
          <form.Field name="customHeaders" mode="array">
            {(arrayField) => (
              <div className="space-y-2">
                {arrayField.state.value.map((_, idx) => (
                  <div key={idx} className="flex gap-2">
                    <form.Field name={`customHeaders[${idx}].direction`}>
                      {(field) => (
                        <select
                          className={`${selectClass} w-28 shrink-0`}
                          value={field.state.value}
                          onChange={(e) =>
                            field.handleChange(e.target.value as 'request' | 'response')
                          }
                        >
                          <option value="request">请求头</option>
                          <option value="response">响应头</option>
                        </select>
                      )}
                    </form.Field>
                    <form.Field name={`customHeaders[${idx}].name`}>
                      {(field) => (
                        <input
                          className={inputClass}
                          value={field.state.value}
                          onChange={(e) => field.handleChange(e.target.value)}
                          placeholder="Header 名称"
                        />
                      )}
                    </form.Field>
                    <form.Field name={`customHeaders[${idx}].value`}>
                      {(field) => (
                        <input
                          className={inputClass}
                          value={field.state.value}
                          onChange={(e) => field.handleChange(e.target.value)}
                          placeholder="值"
                        />
                      )}
                    </form.Field>
                    <button
                      type="button"
                      onClick={() => arrayField.removeValue(idx)}
                      className="btn btn-ghost btn-sm btn-square text-base-content/50 hover:text-error"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    arrayField.pushValue({ direction: 'request', name: '', value: '' })
                  }
                  className="btn btn-ghost btn-xs gap-1 text-primary"
                >
                  <Plus size={13} /> 添加请求头
                </button>
              </div>
            )}
          </form.Field>
        </fieldset>
      </form>
    </Modal>
  )
}

function ProxiesPage() {
  const { show, element } = useToast()
  const { data: hostsData, isLoading } = useProxyHosts()
  const { data: certsData } = useCertificates()
  const { data: settingsData } = useSettings()
  const [modalState, setModalState] = useState<{ open: boolean; editing: ProxyHostDTO | null }>({
    open: false,
    editing: null,
  })
  const [deleteTarget, setDeleteTarget] = useState<ProxyHostDTO | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)

  const caddyReload = useCaddyReload()
  const deleteHost = useDeleteProxyHost()
  const updateHost = useUpdateProxyHost()
  const { data: previewData } = useCaddyPreview()

  const hosts = hostsData?.items ?? []
  const certs = certsData?.items ?? []
  const settings = settingsData?.settings

  const activeCerts = useMemo(
    () => certs.filter((c) => c.status === 'active' || c.status === 'expiring'),
    [certs],
  )

  return (
    <div className="space-y-5">
      {element}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">反向代理</h1>
          <p className="mt-1 text-xs text-base-content/60">
            通过 Caddy 将域名流量转发到内网服务，支持自定义 HTTPS 端口、强制跳转、Basic Auth 与 IP
            黑白名单
            {settings
              ? ` · 默认 HTTP:${settings.defaultHttpPort} / HTTPS:${settings.defaultHttpsPort}`
              : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setPreviewOpen(true)}
            className="btn btn-outline btn-sm gap-1.5"
          >
            <Braces size={14} />
            Caddy JSON
          </button>
          <button
            type="button"
            onClick={() => caddyReload.mutate()}
            disabled={caddyReload.isPending}
            className="btn btn-outline btn-sm gap-1.5"
          >
            <RefreshCw size={14} className={caddyReload.isPending ? 'animate-spin' : ''} />
            重载 Caddy
          </button>
          <button
            type="button"
            onClick={() => setModalState({ open: true, editing: null })}
            className="btn btn-primary btn-sm gap-1.5"
          >
            <Plus size={15} />
            新建站点
          </button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100 shadow-sm">
        <table className="table table-zebra">
          <thead>
            <tr>
              <th>站点</th>
              <th>域名</th>
              <th>端口</th>
              <th>上游</th>
              <th>证书</th>
              <th>安全防护</th>
              <th>状态</th>
              <th className="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={8} className="py-12 text-center">
                  <span className="loading loading-spinner loading-sm text-primary" />
                </td>
              </tr>
            ) : hosts.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-12 text-center text-sm text-base-content/55">
                  暂无反向代理站点，点击右上角「新建站点」开始
                </td>
              </tr>
            ) : (
              hosts.map((host) => (
                <tr key={host.id}>
                  <td className="font-semibold">{host.name}</td>
                  <td>
                    <div className="flex flex-wrap gap-1">
                      {host.domains.map((d) => (
                        <span key={d} className="badge badge-info badge-soft badge-sm font-mono">
                          {d}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="text-xs">
                    {host.enableHttps ? (
                      <>
                        <div className="font-mono font-medium">HTTPS :{host.effectiveHttpsPort}</div>
                        {host.forceHttps ? (
                          <div className="text-base-content/55">
                            HTTP :{host.effectiveHttpPort} → 308
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <div className="font-mono">HTTP :{host.listenPort ?? host.effectiveHttpPort}</div>
                    )}
                  </td>
                  <td className="max-w-52">
                    {host.upstreams.map((u) => (
                      <div key={u} className="truncate font-mono text-xs opacity-80" title={u}>
                        {u}
                      </div>
                    ))}
                  </td>
                  <td className="text-xs">
                    {host.enableHttps ? (
                      host.resolvedCertificateName ? (
                        <span className="badge badge-success badge-soft badge-sm">
                          {host.resolvedCertificateName}
                        </span>
                      ) : (
                        <span className="badge badge-warning badge-soft badge-sm">未匹配</span>
                      )
                    ) : (
                      <span className="text-base-content/40">不适用</span>
                    )}
                  </td>
                  <td>
                    <div className="flex flex-wrap gap-1">
                      {host.basicAuthEnabled ? (
                        <span className="badge badge-secondary badge-soft badge-sm">
                          BasicAuth×{host.basicAuthUsernames.length}
                        </span>
                      ) : null}
                      {host.ipAclMode !== 'none' ? (
                        <span
                          className={`badge badge-soft badge-sm ${
                            host.ipAclMode === 'allow' ? 'badge-success' : 'badge-error'
                          }`}
                        >
                          IP{host.ipAclMode === 'allow' ? '白' : '黑'}名单×{host.ipAclRules.length}
                        </span>
                      ) : null}
                      {host.ipAclMode === 'none' && !host.basicAuthEnabled ? (
                        <span className="text-xs text-base-content/40">—</span>
                      ) : null}
                    </div>
                  </td>
                  <td>
                    <span
                      className={`badge badge-sm ${
                        host.enabled ? 'badge-success badge-soft' : 'badge-ghost'
                      }`}
                    >
                      {host.enabled ? '启用' : '停用'}
                    </span>
                  </td>
                  <td>
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => setModalState({ open: true, editing: host })}
                        title="编辑"
                        className="btn btn-ghost btn-xs btn-square"
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        title={host.enabled ? '停用' : '启用'}
                        onClick={async () => {
                          try {
                            await updateHost.mutateAsync({
                              id: host.id,
                              body: { enabled: !host.enabled },
                            })
                            show(host.enabled ? '站点已停用' : '站点已启用')
                          } catch (err) {
                            show(err instanceof Error ? err.message : '操作失败', 'error')
                          }
                        }}
                        className="btn btn-ghost btn-xs btn-square"
                      >
                        <Play size={14} className={host.enabled ? 'rotate-180' : ''} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(host)}
                        title="删除"
                        className="btn btn-ghost btn-xs btn-square text-error/80 hover:text-error"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {modalState.open ? (
        <ProxyFormModal
          key={modalState.editing?.id ?? 'new'}
          editing={modalState.editing}
          activeCerts={activeCerts}
          defaultHttpsPort={settings?.defaultHttpsPort ?? 443}
          defaultHttpPort={settings?.defaultHttpPort ?? 80}
          onClose={() => setModalState({ open: false, editing: null })}
          onToast={show}
        />
      ) : null}

      <Modal
        open={previewOpen}
        title={`Caddy 配置预览 (${previewData?.activeRoutesCount ?? 0} 路由 / ${previewData?.loadedCertsCount ?? 0} 证书)`}
        onClose={() => setPreviewOpen(false)}
        width="max-w-3xl"
        footer={
          <button
            type="button"
            onClick={() => caddyReload.mutate()}
            disabled={caddyReload.isPending}
            className="btn btn-primary btn-sm"
          >
            {caddyReload.isPending ? <span className="loading loading-spinner loading-xs" /> : null}
            {caddyReload.isPending ? '同步中…' : '推送到 Caddy'}
          </button>
        }
      >
        <div className="mockup-code max-h-[55vh] overflow-auto text-xs">
          <pre className="px-5">
            <code>{JSON.stringify(previewData?.config ?? {}, null, 2)}</code>
          </pre>
        </div>
        {(previewData?.warnings ?? []).length > 0 ? (
          <div className="mt-3 space-y-1.5">
            {previewData?.warnings.map((w, i) => (
              <div key={i} className="alert alert-warning alert-soft py-2 text-xs">
                ⚠ {w}
              </div>
            ))}
          </div>
        ) : null}
      </Modal>

      <ConfirmModal
        open={deleteTarget !== null}
        title="删除反向代理站点"
        message={`确定要删除站点「${deleteTarget?.name}」(${deleteTarget?.domains.join(', ')}) 吗？Caddy 将立即停止代理该域名。`}
        confirmText="删除"
        danger
        loading={deleteHost.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return
          try {
            const res = await deleteHost.mutateAsync(deleteTarget.id)
            if (!res.caddySync.ok) {
              show(`已删除，但 Caddy 同步失败: ${res.caddySync.error}`, 'error')
            } else {
              show('站点已删除并同步 Caddy')
            }
            setDeleteTarget(null)
          } catch (err) {
            show(err instanceof Error ? err.message : '删除失败', 'error')
          }
        }}
      />
    </div>
  )
}
