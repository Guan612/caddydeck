import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  Download,
  History,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react'
import { z } from 'zod'
import {
  ConfirmModal,
  Field,
  Modal,
  extractFieldError,
  fieldInputClass,
  fieldSelectClass,
  fieldTextareaClass,
  selectClass,
  toggleClass,
  useToast,
} from '@/components/ui'
import {
  useCertLogs,
  useCertificates,
  useCreateCertificate,
  useDeleteCertificate,
  useDomains,
  useProviders,
  useRenewCertificate,
  useSettings,
  useUpdateCertificate,
  useUploadCertificate,
} from '@/hooks/api'
import { formatDateTime, formatFqdn, formatRelativeTime } from '@/lib/format'
import type { CertificateDTO, ManagedDomainDTO } from '@/lib/schemas'

export const Route = createFileRoute('/_app/certificates')({
  component: CertificatesPage,
})

const DomainLineSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/, '存在无效域名（支持 example.com 或 *.example.com）')

const SubdomainTokenSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(
    (v) => v === '@' || v === '*' || /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(v),
    '存在无效子域名前缀',
  )

type DomainInputMode = 'root' | 'manual'
type RootScope = 'root_wildcard' | 'wildcard_only' | 'subdomains'

function computeTargetDomains(v: {
  inputMode: DomainInputMode
  rootDomain: string
  scope: RootScope
  subdomainsInput: string
  manualDomains: string
}): string[] {
  if (v.inputMode === 'manual') {
    return Array.from(
      new Set(
        v.manualDomains
          .split(/[\n,]/)
          .map((d) => d.trim().toLowerCase())
          .filter(Boolean),
      ),
    )
  }

  const root = v.rootDomain.trim().toLowerCase()
  if (!root) return []
  if (v.scope === 'root_wildcard') return [root, `*.${root}`]
  if (v.scope === 'wildcard_only') return [`*.${root}`]
  const subs = v.subdomainsInput
    .split(/[\n,]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  return Array.from(new Set(subs.map((s) => formatFqdn(root, s))))
}

const IssueCertFormSchema = z
  .object({
    inputMode: z.enum(['root', 'manual']),
    rootDomain: z.string(),
    scope: z.enum(['root_wildcard', 'wildcard_only', 'subdomains']),
    subdomainsInput: z.string(),
    manualDomains: z.string(),
    name: z.string().trim().min(1, '请输入证书名称').max(100),
    challengeType: z.enum(['dns-01', 'http-01']),
    providerId: z.string(),
    caProvider: z.enum(['letsencrypt', 'letsencrypt_staging', 'zerossl']),
    autoRenew: z.boolean(),
    renewBeforeDays: z.number().int().min(1).max(60),
  })
  .superRefine((v, ctx) => {
    if (v.inputMode === 'root') {
      if (!v.rootDomain) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rootDomain'],
          message: '请选择一个托管根域名',
        })
      }
      if (v.scope === 'subdomains') {
        const subs = v.subdomainsInput
          .split(/[\n,]/)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
        if (subs.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['subdomainsInput'],
            message: '请至少输入一个子域名前缀（如 nas、blog 或 @）',
          })
        } else {
          for (const s of subs) {
            if (!SubdomainTokenSchema.safeParse(s).success) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['subdomainsInput'],
                message: `无效子域名前缀: ${s}`,
              })
              break
            }
          }
        }
      }
    }

    const targets = computeTargetDomains(v)
    if (targets.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [v.inputMode === 'root' ? 'subdomainsInput' : 'manualDomains'],
        message: '请至少指定一个有效域名',
      })
    } else {
      for (const d of targets) {
        if (!DomainLineSchema.safeParse(d).success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [v.inputMode === 'root' ? 'subdomainsInput' : 'manualDomains'],
            message: `无效域名: ${d}`,
          })
          break
        }
      }
    }

    const hasWildcard = targets.some((d) => d.startsWith('*.'))
    if (hasWildcard && v.challengeType !== 'dns-01') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['challengeType'],
        message: '泛域名证书 (*.domain.com) 必须使用 DNS-01 验证方式',
      })
    }
    if (v.challengeType === 'dns-01' && !v.providerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['providerId'],
        message: 'DNS-01 验证必须绑定一个 DNS 服务商凭据',
      })
    }
  })

const UploadCertFormSchema = z.object({
  name: z.string().trim().min(1, '请输入证书名称').max(100),
  certPem: z.string().min(50, '请粘贴完整的 PEM 证书内容'),
  keyPem: z.string().min(50, '请粘贴完整的 PEM 私钥内容'),
})

const EditCertFormSchema = z.object({
  name: z.string().trim().min(1, '请输入证书名称').max(100),
  autoRenew: z.boolean(),
  renewBeforeDays: z.number().int().min(1, '至少提前 1 天').max(60, '最多提前 60 天'),
  caProvider: z.enum(['letsencrypt', 'letsencrypt_staging', 'zerossl']),
})

function IssueCertModal(props: {
  defaultCa: 'letsencrypt' | 'letsencrypt_staging' | 'zerossl'
  dnsProviders: Array<{ id: string; name: string; type: string }>
  managedDomains: ManagedDomainDTO[]
  hasEmail: boolean
  onClose: () => void
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const createCert = useCreateCertificate()
  const firstDomain = props.managedDomains[0]
  const initialMode: DomainInputMode = firstDomain ? 'root' : 'manual'

  const form = useForm({
    defaultValues: {
      inputMode: initialMode,
      rootDomain: firstDomain?.domain ?? '',
      scope: 'root_wildcard' as RootScope,
      subdomainsInput: '',
      manualDomains: '',
      name: firstDomain ? `${firstDomain.domain} 泛域名证书` : '',
      challengeType: 'dns-01' as 'dns-01' | 'http-01',
      providerId: firstDomain?.providerId ?? props.dnsProviders[0]?.id ?? '',
      caProvider: props.defaultCa,
      autoRenew: true,
      renewBeforeDays: 30,
    },
    validators: {
      onSubmit: IssueCertFormSchema,
    },
    onSubmit: async ({ value }) => {
      const domains = computeTargetDomains(value)
      try {
        const res = await createCert.mutateAsync({
          name: value.name.trim(),
          domains,
          challengeType: value.challengeType,
          providerId: value.challengeType === 'dns-01' ? value.providerId : null,
          caProvider: value.caProvider,
          autoRenew: value.autoRenew,
          renewBeforeDays: Number(value.renewBeforeDays),
          issueImmediately: true,
        })
        if (res.error) {
          props.onToast(`证书已创建但签发失败: ${res.error}`, 'error')
        } else {
          props.onToast('证书签发成功')
        }
        props.onClose()
      } catch (err) {
        props.onToast(err instanceof Error ? err.message : '创建失败', 'error')
      }
    },
  })

  const handleRootDomainChange = (nextRoot: string) => {
    form.setFieldValue('rootDomain', nextRoot)
    const found = props.managedDomains.find((d) => d.domain === nextRoot)
    if (found) {
      form.setFieldValue('providerId', found.providerId)
      const currentName = form.state.values.name.trim()
      if (!currentName || currentName.endsWith('泛域名证书') || currentName.endsWith('证书')) {
        form.setFieldValue(
          'name',
          form.state.values.scope === 'subdomains'
            ? `${found.domain} 子域名证书`
            : `${found.domain} 泛域名证书`,
        )
      }
    }
  }

  return (
    <Modal
      open
      title="申请新证书"
      onClose={props.onClose}
      width="max-w-xl"
      footer={
        <>
          <button type="button" onClick={props.onClose} className="btn btn-ghost btn-sm">
            取消
          </button>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <button
                type="submit"
                form="issue-cert-form"
                disabled={isSubmitting}
                className="btn btn-primary btn-sm"
              >
                {isSubmitting ? <span className="loading loading-spinner loading-xs" /> : null}
                {isSubmitting ? '签发中，可能需要 1-2 分钟…' : '立即签发'}
              </button>
            )}
          </form.Subscribe>
        </>
      }
    >
      <form
        id="issue-cert-form"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void form.handleSubmit()
        }}
        className="space-y-3.5"
      >
        {!props.hasEmail ? (
          <div role="alert" className="alert alert-warning alert-soft py-2 text-xs">
            尚未配置 ACME 联系邮箱，建议前往「系统设置」填写以便接收 CA 到期提醒。
          </div>
        ) : null}

        {/* Mode Switcher: Root Domain vs Manual */}
        <form.Subscribe selector={(s) => s.values.inputMode}>
          {(inputMode) => (
            <div className="flex items-center justify-between gap-2">
              <div role="tablist" className="tabs tabs-box tabs-xs">
                <button
                  type="button"
                  role="tab"
                  className={`tab ${inputMode === 'root' ? 'tab-active' : ''}`}
                  disabled={props.managedDomains.length === 0}
                  onClick={() => form.setFieldValue('inputMode', 'root')}
                >
                  按根域名选择（推荐）
                </button>
                <button
                  type="button"
                  role="tab"
                  className={`tab ${inputMode === 'manual' ? 'tab-active' : ''}`}
                  onClick={() => form.setFieldValue('inputMode', 'manual')}
                >
                  手动多行输入
                </button>
              </div>
              {props.managedDomains.length === 0 ? (
                <Link to="/domains" className="link link-primary text-xs">
                  去同步根域名 →
                </Link>
              ) : null}
            </div>
          )}
        </form.Subscribe>

        <form.Subscribe
          selector={(s) => ({
            inputMode: s.values.inputMode,
            rootDomain: s.values.rootDomain,
            scope: s.values.scope,
            subdomainsInput: s.values.subdomainsInput,
            manualDomains: s.values.manualDomains,
          })}
        >
          {(state) => {
            const previewDomains = computeTargetDomains(state)
            return (
              <>
                {state.inputMode === 'root' ? (
                  <div className="space-y-3 rounded-box border border-base-300 bg-base-200/40 p-3.5">
                    <form.Field name="rootDomain">
                      {(field) => {
                        const err = field.state.meta.isTouched
                          ? extractFieldError(field.state.meta.errors)
                          : null
                        return (
                          <Field
                            label="托管根域名"
                            required
                            hint="切换根域名会自动关联对应的 DNS 服务商凭据"
                            error={err}
                          >
                            <select
                              className={fieldSelectClass(Boolean(err))}
                              value={field.state.value}
                              onBlur={field.handleBlur}
                              onChange={(e) => handleRootDomainChange(e.target.value)}
                            >
                              <option value="">请选择根域名</option>
                              {props.managedDomains.map((d) => (
                                <option key={d.id} value={d.domain}>
                                  {d.domain} ({d.providerName} · {d.providerType})
                                </option>
                              ))}
                            </select>
                          </Field>
                        )
                      }}
                    </form.Field>

                    <div>
                      <div className="mb-1.5 text-xs font-medium text-base-content/75">
                        覆盖范围
                      </div>
                      <div className="join w-full">
                        <button
                          type="button"
                          onClick={() => {
                            form.setFieldValue('scope', 'root_wildcard')
                            form.setFieldValue('challengeType', 'dns-01')
                          }}
                          className={`btn btn-xs join-item flex-1 ${
                            state.scope === 'root_wildcard' ? 'btn-primary' : 'btn-ghost border-base-300'
                          }`}
                        >
                          根域名 + 泛域名 (推荐)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            form.setFieldValue('scope', 'wildcard_only')
                            form.setFieldValue('challengeType', 'dns-01')
                          }}
                          className={`btn btn-xs join-item flex-1 ${
                            state.scope === 'wildcard_only' ? 'btn-primary' : 'btn-ghost border-base-300'
                          }`}
                        >
                          仅泛域名 (*.)
                        </button>
                        <button
                          type="button"
                          onClick={() => form.setFieldValue('scope', 'subdomains')}
                          className={`btn btn-xs join-item flex-1 ${
                            state.scope === 'subdomains' ? 'btn-primary' : 'btn-ghost border-base-300'
                          }`}
                        >
                          指定子域名
                        </button>
                      </div>
                    </div>

                    {state.scope === 'subdomains' ? (
                      <form.Field name="subdomainsInput">
                        {(field) => {
                          const err = field.state.meta.isTouched
                            ? extractFieldError(field.state.meta.errors)
                            : null
                          return (
                            <Field
                              label="子域名前缀"
                              required
                              hint={`用逗号或换行分隔，例如 nas, blog, @（自动拼接 .${state.rootDomain || 'example.com'}）`}
                              error={err}
                            >
                              <input
                                className={`${fieldInputClass(Boolean(err))} font-mono`}
                                value={field.state.value}
                                onBlur={field.handleBlur}
                                onChange={(e) => field.handleChange(e.target.value)}
                                placeholder="nas, ha, blog"
                              />
                            </Field>
                          )
                        }}
                      </form.Field>
                    ) : null}

                    {previewDomains.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs">
                        <span className="text-base-content/55">将签发：</span>
                        {previewDomains.map((d) => (
                          <span key={d} className="badge badge-info badge-soft badge-xs font-mono">
                            {d}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <form.Field name="manualDomains">
                    {(field) => {
                      const err = field.state.meta.isTouched
                        ? extractFieldError(field.state.meta.errors)
                        : null
                      return (
                        <Field
                          label="域名列表"
                          required
                          hint="每行一个域名；泛域名写作 *.example.com（泛域名仅支持 DNS-01）"
                          error={err}
                        >
                          <textarea
                            className={`${fieldTextareaClass(Boolean(err))} min-h-20 font-mono`}
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                            placeholder={'example.com\n*.example.com'}
                          />
                        </Field>
                      )
                    }}
                  </form.Field>
                )}
              </>
            )
          }}
        </form.Subscribe>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <form.Field name="name">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field label="证书名称" required error={err}>
                  <input
                    className={fieldInputClass(Boolean(err))}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder="泛域名证书"
                  />
                </Field>
              )
            }}
          </form.Field>
          <form.Field name="caProvider">
            {(field) => (
              <Field label="证书颁发机构" required>
                <select
                  className={selectClass}
                  value={field.state.value}
                  onChange={(e) =>
                    field.handleChange(
                      e.target.value as 'letsencrypt' | 'letsencrypt_staging' | 'zerossl',
                    )
                  }
                >
                  <option value="letsencrypt">Let's Encrypt (正式)</option>
                  <option value="letsencrypt_staging">Let's Encrypt (测试 Staging)</option>
                  <option value="zerossl">ZeroSSL</option>
                </select>
              </Field>
            )}
          </form.Field>
        </div>

        <form.Subscribe selector={(s) => s.values.challengeType}>
          {(challengeType) => (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <form.Field name="challengeType">
                {(field) => {
                  const err = field.state.meta.isTouched
                    ? extractFieldError(field.state.meta.errors)
                    : null
                  return (
                    <Field label="验证方式" required error={err}>
                      <select
                        className={fieldSelectClass(Boolean(err))}
                        value={field.state.value}
                        onChange={(e) =>
                          field.handleChange(e.target.value as 'dns-01' | 'http-01')
                        }
                      >
                        <option value="dns-01">DNS-01 (支持泛域名，推荐)</option>
                        <option value="http-01">HTTP-01 (需要开放 80 端口)</option>
                      </select>
                    </Field>
                  )
                }}
              </form.Field>
              {challengeType === 'dns-01' ? (
                <form.Field name="providerId">
                  {(field) => {
                    const err = field.state.meta.isTouched
                      ? extractFieldError(field.state.meta.errors)
                      : null
                    return (
                      <Field label="DNS 服务商凭据" required error={err}>
                        <select
                          className={fieldSelectClass(Boolean(err))}
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                        >
                          <option value="">请选择</option>
                          {props.dnsProviders.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.type})
                            </option>
                          ))}
                        </select>
                      </Field>
                    )
                  }}
                </form.Field>
              ) : null}
            </div>
          )}
        </form.Subscribe>

        <div className="grid grid-cols-2 items-center gap-3">
          <form.Field name="autoRenew">
            {(field) => (
              <label className="flex cursor-pointer items-center justify-between rounded-box border border-base-300 bg-base-200/60 px-3 py-2.5 text-sm">
                <span>到期自动续签</span>
                <input
                  type="checkbox"
                  className={toggleClass}
                  checked={field.state.value}
                  onChange={(e) => field.handleChange(e.target.checked)}
                />
              </label>
            )}
          </form.Field>
          <form.Field name="renewBeforeDays">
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

        <form.Subscribe selector={(s) => s.values.caProvider}>
          {(caProvider) =>
            caProvider === 'zerossl' ? (
              <div role="alert" className="alert alert-warning alert-soft py-2 text-xs">
                使用 ZeroSSL 需要在「系统设置」中预先填写 EAB KID 与 EAB HMAC Key。
              </div>
            ) : null
          }
        </form.Subscribe>
      </form>
    </Modal>
  )
}

function UploadCertModal(props: {
  onClose: () => void
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const uploadCert = useUploadCertificate()

  const form = useForm({
    defaultValues: {
      name: '',
      certPem: '',
      keyPem: '',
    },
    validators: {
      onSubmit: UploadCertFormSchema,
    },
    onSubmit: async ({ value }) => {
      try {
        await uploadCert.mutateAsync(value)
        props.onToast('证书导入成功')
        props.onClose()
      } catch (err) {
        props.onToast(err instanceof Error ? err.message : '导入失败', 'error')
      }
    },
  })

  return (
    <Modal
      open
      title="导入自有证书"
      onClose={props.onClose}
      width="max-w-xl"
      footer={
        <>
          <button type="button" onClick={props.onClose} className="btn btn-ghost btn-sm">
            取消
          </button>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <button
                type="submit"
                form="upload-cert-form"
                disabled={isSubmitting}
                className="btn btn-primary btn-sm"
              >
                {isSubmitting ? <span className="loading loading-spinner loading-xs" /> : null}
                {isSubmitting ? '导入中…' : '导入'}
              </button>
            )}
          </form.Subscribe>
        </>
      }
    >
      <form
        id="upload-cert-form"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void form.handleSubmit()
        }}
        className="space-y-3.5"
      >
        <form.Field name="name">
          {(field) => {
            const err = field.state.meta.isTouched
              ? extractFieldError(field.state.meta.errors)
              : null
            return (
              <Field label="证书名称" required error={err}>
                <input
                  className={fieldInputClass(Boolean(err))}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder="我的证书"
                />
              </Field>
            )
          }}
        </form.Field>
        <form.Field name="certPem">
          {(field) => {
            const err = field.state.meta.isTouched
              ? extractFieldError(field.state.meta.errors)
              : null
            return (
              <Field
                label="证书 PEM (fullchain)"
                required
                hint="包含完整证书链，-----BEGIN CERTIFICATE----- 开头"
                error={err}
              >
                <textarea
                  className={`${fieldTextareaClass(Boolean(err))} min-h-28 font-mono text-xs`}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                />
              </Field>
            )
          }}
        </form.Field>
        <form.Field name="keyPem">
          {(field) => {
            const err = field.state.meta.isTouched
              ? extractFieldError(field.state.meta.errors)
              : null
            return (
              <Field label="私钥 PEM (privkey)" required error={err}>
                <textarea
                  className={`${fieldTextareaClass(Boolean(err))} min-h-28 font-mono text-xs`}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                />
              </Field>
            )
          }}
        </form.Field>
      </form>
    </Modal>
  )
}

function EditCertModal(props: {
  cert: CertificateDTO
  onClose: () => void
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const updateCert = useUpdateCertificate()

  const form = useForm({
    defaultValues: {
      name: props.cert.name,
      autoRenew: props.cert.autoRenew,
      renewBeforeDays: props.cert.renewBeforeDays,
      caProvider: props.cert.caProvider,
    },
    validators: {
      onSubmit: EditCertFormSchema,
    },
    onSubmit: async ({ value }) => {
      try {
        await updateCert.mutateAsync({ id: props.cert.id, body: value })
        props.onToast('设置已保存')
        props.onClose()
      } catch (err) {
        props.onToast(err instanceof Error ? err.message : '保存失败', 'error')
      }
    },
  })

  return (
    <Modal
      open
      title="编辑证书续签设置"
      onClose={props.onClose}
      footer={
        <>
          <button type="button" onClick={props.onClose} className="btn btn-ghost btn-sm">
            取消
          </button>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <button
                type="submit"
                form="edit-cert-form"
                disabled={isSubmitting}
                className="btn btn-primary btn-sm"
              >
                {isSubmitting ? <span className="loading loading-spinner loading-xs" /> : null}
                {isSubmitting ? '保存中…' : '保存'}
              </button>
            )}
          </form.Subscribe>
        </>
      }
    >
      <form
        id="edit-cert-form"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void form.handleSubmit()
        }}
        className="space-y-3.5"
      >
        <form.Field name="name">
          {(field) => {
            const err = field.state.meta.isTouched
              ? extractFieldError(field.state.meta.errors)
              : null
            return (
              <Field label="证书名称" required error={err}>
                <input
                  className={fieldInputClass(Boolean(err))}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                />
              </Field>
            )
          }}
        </form.Field>
        <form.Field name="caProvider">
          {(field) => (
            <Field label="证书颁发机构" hint="切换 CA 后下次续签生效">
              <select
                className={selectClass}
                value={field.state.value}
                onChange={(e) =>
                  field.handleChange(
                    e.target.value as 'letsencrypt' | 'letsencrypt_staging' | 'zerossl',
                  )
                }
              >
                <option value="letsencrypt">Let's Encrypt (正式)</option>
                <option value="letsencrypt_staging">Let's Encrypt (测试 Staging)</option>
                <option value="zerossl">ZeroSSL</option>
              </select>
            </Field>
          )}
        </form.Field>
        <div className="grid grid-cols-2 items-center gap-3">
          <form.Field name="autoRenew">
            {(field) => (
              <label className="flex cursor-pointer items-center justify-between rounded-box border border-base-300 bg-base-200/60 px-3 py-2.5 text-sm">
                <span>到期自动续签</span>
                <input
                  type="checkbox"
                  className={toggleClass}
                  checked={field.state.value}
                  onChange={(e) => field.handleChange(e.target.checked)}
                />
              </label>
            )}
          </form.Field>
          <form.Field name="renewBeforeDays">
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
      </form>
    </Modal>
  )
}

function CertificatesPage() {
  const { show, element } = useToast()
  const qc = useQueryClient()
  const { data: certsData, isLoading } = useCertificates()
  const { data: providersData } = useProviders()
  const { data: domainsData } = useDomains()
  const { data: settingsData } = useSettings()

  const [issueOpen, setIssueOpen] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<CertificateDTO | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CertificateDTO | null>(null)
  const [logsCertId, setLogsCertId] = useState<string | null>(null)

  const { data: logsData } = useCertLogs(logsCertId)

  const certs = certsData?.items ?? []
  const dnsProviders = providersData?.items ?? []
  const managedDomains = domainsData?.items ?? []
  const email = settingsData?.settings.acmeEmail ?? ''

  const statusMeta = (cert: CertificateDTO) => {
    switch (cert.status) {
      case 'active':
        return { cls: 'badge-success badge-soft', text: '有效' }
      case 'expiring':
        return {
          cls: 'badge-warning badge-soft',
          text: `即将过期 (${cert.daysRemaining ?? '?'}天)`,
        }
      case 'error':
        return { cls: 'badge-error badge-soft', text: '异常' }
      case 'issuing':
        return { cls: 'badge-info badge-soft', text: '签发中…' }
      default:
        return { cls: 'badge-ghost', text: '待签发' }
    }
  }

  const renewCert = useRenewCertificate()
  const deleteCert = useDeleteCertificate()
  const [renewingId, setRenewingId] = useState<string | null>(null)

  return (
    <div className="space-y-5">
      {element}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">SSL 证书管理</h1>
          <p className="mt-1 text-xs text-base-content/60">
            选择已纳管的根域名即可一键申请泛域名证书并自动续签，或导入自有 PEM 证书
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            className="btn btn-outline btn-sm gap-1.5"
          >
            <Upload size={14} />
            导入证书
          </button>
          <button
            type="button"
            onClick={() => setIssueOpen(true)}
            className="btn btn-primary btn-sm gap-1.5"
          >
            <Plus size={15} />
            申请证书
          </button>
        </div>
      </div>

      {dnsProviders.length === 0 ? (
        <div role="alert" className="alert alert-warning alert-soft text-sm">
          <AlertTriangle size={18} />
          <span>
            使用 DNS-01 泛域名证书需要至少一个 DNS 服务商凭据，
            <Link to="/providers" className="link font-medium">
              前往添加 →
            </Link>
          </span>
        </div>
      ) : managedDomains.length === 0 ? (
        <div role="alert" className="alert alert-info alert-soft text-sm">
          <Layers size={18} />
          <span>
            提示：先在「域名管理」同步或添加根域名后，申请证书时可直接下拉选择根域名并自动绑定 DNS 凭据。
            <Link to="/domains" className="link ml-1 font-medium">
              前往同步域名 →
            </Link>
          </span>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {isLoading ? (
          <div className="col-span-full flex justify-center py-16">
            <span className="loading loading-spinner loading-md text-primary" />
          </div>
        ) : certs.length === 0 ? (
          <div className="card col-span-full border border-base-300 bg-base-100">
            <div className="card-body py-14 text-center text-sm text-base-content/55">
              暂无证书，点击右上角「申请证书」为你的根域名一键签发泛域名证书
            </div>
          </div>
        ) : (
          certs.map((cert) => {
            const meta = statusMeta(cert)
            return (
              <div key={cert.id} className="card border border-base-300 bg-base-100 shadow-sm">
                <div className="card-body gap-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                        <ShieldCheck size={18} />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{cert.name}</span>
                          <span className={`badge badge-sm ${meta.cls}`}>{meta.text}</span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {cert.domains.map((d) => (
                            <span key={d} className="badge badge-info badge-soft badge-xs font-mono">
                              {d}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        title="续签"
                        disabled={renewingId !== null || cert.challengeType === 'manual'}
                        onClick={async () => {
                          setRenewingId(cert.id)
                          show(`正在为「${cert.name}」向 CA 申请续签，请稍候…`, 'info')
                          try {
                            await renewCert.mutateAsync(cert.id)
                            show(`证书「${cert.name}」续签成功并已热重载 Caddy`)
                          } catch (err) {
                            show(err instanceof Error ? err.message : '续签失败', 'error')
                          } finally {
                            setRenewingId(null)
                          }
                        }}
                        className="btn btn-ghost btn-xs btn-square text-success disabled:opacity-30"
                      >
                        <RefreshCw
                          size={14}
                          className={renewingId === cert.id ? 'animate-spin' : ''}
                        />
                      </button>
                      <button
                        type="button"
                        title="操作日志"
                        onClick={() => setLogsCertId(cert.id)}
                        className="btn btn-ghost btn-xs btn-square"
                      >
                        <History size={14} />
                      </button>
                      {cert.challengeType !== 'manual' ? (
                        <>
                          <a
                            title="下载证书"
                            href={`/api/certificates/${cert.id}/download`}
                            className="btn btn-ghost btn-xs btn-square"
                          >
                            <Download size={14} />
                          </a>
                          <button
                            type="button"
                            title="编辑续签设置"
                            onClick={() => setEditTarget(cert)}
                            className="btn btn-ghost btn-xs btn-square"
                          >
                            <Pencil size={14} />
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        title="删除"
                        onClick={() => setDeleteTarget(cert)}
                        className="btn btn-ghost btn-xs btn-square text-error/80 hover:text-error"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-box bg-base-200/50 p-3 text-xs">
                    <div>
                      <dt className="text-base-content/55">CA</dt>
                      <dd className="font-medium">
                        {cert.issuer ?? cert.caProvider}
                        {cert.caProvider === 'letsencrypt_staging' ? ' (测试环境)' : ''}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-base-content/55">验证方式</dt>
                      <dd className="font-medium">
                        {cert.challengeType === 'dns-01'
                          ? `DNS-01 · ${cert.providerName ?? '未绑定'}`
                          : cert.challengeType === 'http-01'
                            ? 'HTTP-01'
                            : '手动导入'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-base-content/55">有效期至</dt>
                      <dd className="font-medium">{formatDateTime(cert.notAfter)}</dd>
                    </div>
                    <div>
                      <dt className="text-base-content/55">自动续签</dt>
                      <dd className="font-medium">
                        {cert.autoRenew && cert.challengeType !== 'manual'
                          ? `开启 (提前 ${cert.renewBeforeDays} 天)`
                          : '关闭'}
                      </dd>
                    </div>
                  </dl>

                  {cert.lastError ? (
                    <div
                      role="alert"
                      className="alert alert-error alert-soft truncate py-2 text-xs"
                      title={cert.lastError}
                    >
                      {cert.lastError}
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })
        )}
      </div>

      {issueOpen ? (
        <IssueCertModal
          defaultCa={settingsData?.settings.acmeDefaultCa ?? 'letsencrypt'}
          dnsProviders={dnsProviders}
          managedDomains={managedDomains}
          hasEmail={Boolean(email)}
          onClose={() => setIssueOpen(false)}
          onToast={show}
        />
      ) : null}
      {uploadOpen ? (
        <UploadCertModal onClose={() => setUploadOpen(false)} onToast={show} />
      ) : null}
      {editTarget ? (
        <EditCertModal cert={editTarget} onClose={() => setEditTarget(null)} onToast={show} />
      ) : null}

      <ConfirmModal
        open={deleteTarget !== null}
        title="删除证书"
        message={`确定要删除证书「${deleteTarget?.name}」吗？正在引用它的反代站点将回退为自动匹配其他证书。`}
        confirmText="删除"
        danger
        loading={deleteCert.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return
          try {
            await deleteCert.mutateAsync(deleteTarget.id)
            show('证书已删除')
            setDeleteTarget(null)
          } catch (err) {
            show(err instanceof Error ? err.message : '删除失败', 'error')
          }
        }}
      />

      <Modal
        open={logsCertId !== null}
        title="证书操作日志"
        onClose={() => {
          setLogsCertId(null)
          void qc.invalidateQueries({ queryKey: ['certificates'] })
        }}
        width="max-w-2xl"
      >
        {(logsData?.items ?? []).length === 0 ? (
          <div className="py-8 text-center text-sm text-base-content/55">暂无操作记录</div>
        ) : (
          <ul className="space-y-2.5">
            {(logsData?.items ?? []).map((log) => (
              <li
                key={log.id}
                className="rounded-box border border-base-300 bg-base-200/50 p-3"
              >
                <div className="flex items-center justify-between text-xs">
                  <span
                    className={`badge badge-sm ${
                      log.status === 'success'
                        ? 'badge-success badge-soft'
                        : 'badge-error badge-soft'
                    }`}
                  >
                    {log.action === 'issue' ? '签发' : log.action === 'renew' ? '续签' : '导入'}
                    {log.status === 'success' ? '成功' : '失败'}
                  </span>
                  <span className="text-base-content/55">{formatRelativeTime(log.createdAt)}</span>
                </div>
                <div className="mt-1.5 text-xs">{log.message}</div>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </div>
  )
}
