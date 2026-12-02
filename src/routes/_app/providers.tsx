import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { createFileRoute, Link } from '@tanstack/react-router'
import { CloudDownload, Pencil, PlugZap, Plus, Trash2 } from 'lucide-react'
import { z } from 'zod'
import {
  ConfirmModal,
  Field,
  Modal,
  extractFieldError,
  fieldInputClass,
  selectClass,
  useToast,
} from '@/components/ui'
import {
  useCreateProvider,
  useDeleteProvider,
  useProviders,
  useSyncProviderDomains,
  useTestProvider,
  useUpdateProvider,
} from '@/hooks/api'
import type { DnsProviderDTO, DnsProviderType } from '@/lib/schemas'

export const Route = createFileRoute('/_app/providers')({
  component: ProvidersPage,
})

const PROVIDER_LABELS: Record<DnsProviderType, string> = {
  cloudflare: 'Cloudflare',
  aliyun: '阿里云 DNS',
  dnspod: '腾讯云 DNSPod',
}

function createProviderFormSchema(isEdit: boolean) {
  return z
    .object({
      name: z.string().trim().min(1, '请输入凭据名称').max(80),
      type: z.enum(['cloudflare', 'aliyun', 'dnspod']),
      apiToken: z.string(),
      zoneId: z.string(),
      accessKeyId: z.string(),
      accessKeySecret: z.string(),
      secretId: z.string(),
      secretKey: z.string(),
    })
    .superRefine((v, ctx) => {
      if (isEdit) return
      if (v.type === 'cloudflare' && v.apiToken.trim().length < 10) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['apiToken'],
          message: '请输入有效的 Cloudflare API Token（至少 10 位）',
        })
      }
      if (v.type === 'aliyun') {
        if (v.accessKeyId.trim().length < 4) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['accessKeyId'],
            message: '请填写阿里云 AccessKey ID',
          })
        }
        if (v.accessKeySecret.trim().length < 4) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['accessKeySecret'],
            message: '请填写阿里云 AccessKey Secret',
          })
        }
      }
      if (v.type === 'dnspod') {
        if (v.secretId.trim().length < 4) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['secretId'],
            message: '请填写腾讯云 SecretId',
          })
        }
        if (v.secretKey.trim().length < 4) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['secretKey'],
            message: '请填写腾讯云 SecretKey',
          })
        }
      }
    })
}

function ProviderFormModal(props: {
  editing: DnsProviderDTO | null
  onClose: () => void
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const createProvider = useCreateProvider()
  const updateProvider = useUpdateProvider()
  const isEdit = props.editing !== null

  const form = useForm({
    defaultValues: {
      name: props.editing?.name ?? '',
      type: (props.editing?.type ?? 'cloudflare') as DnsProviderType,
      apiToken: '',
      zoneId: '',
      accessKeyId: '',
      accessKeySecret: '',
      secretId: '',
      secretKey: '',
    },
    validators: {
      onSubmit: createProviderFormSchema(isEdit),
    },
    onSubmit: async ({ value }) => {
      try {
        if (props.editing) {
          const credentials: Record<string, string> = {}
          if (value.type === 'cloudflare') {
            if (value.apiToken.trim()) credentials.apiToken = value.apiToken.trim()
            if (value.zoneId.trim()) credentials.zoneId = value.zoneId.trim()
          } else if (value.type === 'aliyun') {
            if (value.accessKeyId.trim()) credentials.accessKeyId = value.accessKeyId.trim()
            if (value.accessKeySecret.trim())
              credentials.accessKeySecret = value.accessKeySecret.trim()
          } else {
            if (value.secretId.trim()) credentials.secretId = value.secretId.trim()
            if (value.secretKey.trim()) credentials.secretKey = value.secretKey.trim()
          }
          await updateProvider.mutateAsync({
            id: props.editing.id,
            body: { name: value.name.trim(), credentials },
          })
          props.onToast('凭据已更新')
        } else {
          const credentials =
            value.type === 'cloudflare'
              ? {
                  apiToken: value.apiToken.trim(),
                  ...(value.zoneId.trim() ? { zoneId: value.zoneId.trim() } : {}),
                }
              : value.type === 'aliyun'
                ? {
                    accessKeyId: value.accessKeyId.trim(),
                    accessKeySecret: value.accessKeySecret.trim(),
                  }
                : {
                    secretId: value.secretId.trim(),
                    secretKey: value.secretKey.trim(),
                  }
          await createProvider.mutateAsync({
            name: value.name.trim(),
            type: value.type,
            credentials,
          })
          props.onToast('凭据已保存')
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
      title={isEdit ? '编辑 DNS 服务商凭据' : '添加 DNS 服务商凭据'}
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
                form="provider-form"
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
        id="provider-form"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void form.handleSubmit()
        }}
        className="space-y-3.5"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <form.Field name="name">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field label="凭据名称" required error={err}>
                  <input
                    className={fieldInputClass(Boolean(err))}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder="主域名 Cloudflare"
                  />
                </Field>
              )
            }}
          </form.Field>
          <form.Field name="type">
            {(field) => (
              <Field label="服务商类型" required>
                <select
                  className={selectClass}
                  value={field.state.value}
                  disabled={isEdit}
                  onChange={(e) => field.handleChange(e.target.value as DnsProviderType)}
                >
                  <option value="cloudflare">Cloudflare</option>
                  <option value="aliyun">阿里云 DNS (AliDNS)</option>
                  <option value="dnspod">腾讯云 DNSPod</option>
                </select>
              </Field>
            )}
          </form.Field>
        </div>

        <form.Subscribe selector={(s) => s.values.type}>
          {(providerType) => (
            <>
              {providerType === 'cloudflare' ? (
                <>
                  <form.Field name="apiToken">
                    {(field) => {
                      const err = field.state.meta.isTouched
                        ? extractFieldError(field.state.meta.errors)
                        : null
                      return (
                        <Field
                          label="API Token"
                          required={!isEdit}
                          hint="在 Cloudflare 仪表盘 My Profile → API Tokens 创建，需授予对应 Zone 的 DNS 编辑权限"
                          error={err}
                        >
                          <input
                            className={fieldInputClass(Boolean(err))}
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                            placeholder={isEdit ? '留空保持不变' : 'Paste API Token'}
                            autoComplete="off"
                          />
                        </Field>
                      )
                    }}
                  </form.Field>
                  <form.Field name="zoneId">
                    {(field) => (
                      <Field label="Zone ID（可选）" hint="留空自动根据域名匹配 Zone">
                        <input
                          className={fieldInputClass()}
                          value={field.state.value}
                          onChange={(e) => field.handleChange(e.target.value)}
                          placeholder="可选"
                          autoComplete="off"
                        />
                      </Field>
                    )}
                  </form.Field>
                </>
              ) : null}

              {providerType === 'aliyun' ? (
                <>
                  <form.Field name="accessKeyId">
                    {(field) => {
                      const err = field.state.meta.isTouched
                        ? extractFieldError(field.state.meta.errors)
                        : null
                      return (
                        <Field
                          label="AccessKey ID"
                          required={!isEdit}
                          hint="在阿里云 RAM 控制台创建，建议使用仅授权 AliyunDNSFullAccess 的子账号"
                          error={err}
                        >
                          <input
                            className={fieldInputClass(Boolean(err))}
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                            placeholder={isEdit ? '留空保持不变' : 'LTAI...'}
                            autoComplete="off"
                          />
                        </Field>
                      )
                    }}
                  </form.Field>
                  <form.Field name="accessKeySecret">
                    {(field) => {
                      const err = field.state.meta.isTouched
                        ? extractFieldError(field.state.meta.errors)
                        : null
                      return (
                        <Field label="AccessKey Secret" required={!isEdit} error={err}>
                          <input
                            className={fieldInputClass(Boolean(err))}
                            type="password"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                            placeholder={isEdit ? '留空保持不变' : ''}
                            autoComplete="new-password"
                          />
                        </Field>
                      )
                    }}
                  </form.Field>
                </>
              ) : null}

              {providerType === 'dnspod' ? (
                <>
                  <form.Field name="secretId">
                    {(field) => {
                      const err = field.state.meta.isTouched
                        ? extractFieldError(field.state.meta.errors)
                        : null
                      return (
                        <Field
                          label="SecretId"
                          required={!isEdit}
                          hint="在腾讯云访问管理 CAM 创建 API 密钥，建议使用仅授权 DNSPod 权限的子账号"
                          error={err}
                        >
                          <input
                            className={fieldInputClass(Boolean(err))}
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                            placeholder={isEdit ? '留空保持不变' : 'AKID...'}
                            autoComplete="off"
                          />
                        </Field>
                      )
                    }}
                  </form.Field>
                  <form.Field name="secretKey">
                    {(field) => {
                      const err = field.state.meta.isTouched
                        ? extractFieldError(field.state.meta.errors)
                        : null
                      return (
                        <Field label="SecretKey" required={!isEdit} error={err}>
                          <input
                            className={fieldInputClass(Boolean(err))}
                            type="password"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                            placeholder={isEdit ? '留空保持不变' : ''}
                            autoComplete="new-password"
                          />
                        </Field>
                      )
                    }}
                  </form.Field>
                </>
              ) : null}
            </>
          )}
        </form.Subscribe>

        {isEdit ? (
          <div role="alert" className="alert alert-info alert-soft py-2 text-xs">
            编辑模式：凭据字段留空表示保持原值不变。
          </div>
        ) : null}
      </form>
    </Modal>
  )
}

function ProvidersPage() {
  const { show, element } = useToast()
  const { data: providersData, isLoading } = useProviders()
  const [modalState, setModalState] = useState<{ open: boolean; editing: DnsProviderDTO | null }>({
    open: false,
    editing: null,
  })
  const [deleteTarget, setDeleteTarget] = useState<DnsProviderDTO | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>(
    {},
  )

  const providers = providersData?.items ?? []
  const deleteProvider = useDeleteProvider()
  const testProvider = useTestProvider()
  const syncDomains = useSyncProviderDomains()
  const [syncingId, setSyncingId] = useState<string | null>(null)

  const handleSyncDomains = async (p: DnsProviderDTO) => {
    setSyncingId(p.id)
    try {
      const res = await syncDomains.mutateAsync(p.id)
      show(`已从「${p.name}」同步 ${res.total} 个根域名（新增 ${res.added} 个）`)
    } catch (err) {
      show(err instanceof Error ? err.message : '同步域名失败', 'error')
    } finally {
      setSyncingId(null)
    }
  }

  const handleTest = async (p: DnsProviderDTO) => {
    setTestingId(p.id)
    try {
      const res = await testProvider.mutateAsync(p.id)
      setTestResults((prev) => ({ ...prev, [p.id]: res }))
      if (res.ok) show(res.message)
      else show(res.message, 'error')
    } catch (err) {
      show(err instanceof Error ? err.message : '测试失败', 'error')
    } finally {
      setTestingId(null)
    }
  }

  return (
    <div className="space-y-5">
      {element}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">DNS 服务商凭据</h1>
          <p className="mt-1 text-xs text-base-content/60">
            同一套凭据同时用于 DDNS 动态解析与 DNS-01 泛域名证书签发，密钥使用 AES-256-GCM 加密存储
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModalState({ open: true, editing: null })}
          className="btn btn-primary btn-sm gap-1.5"
        >
          <Plus size={15} />
          添加凭据
        </button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <span className="loading loading-spinner loading-md text-primary" />
        </div>
      ) : providers.length === 0 ? (
        <div className="card border border-base-300 bg-base-100">
          <div className="card-body py-14 text-center text-sm text-base-content/55">
            暂无 DNS 服务商凭据，点击右上角「添加凭据」接入 Cloudflare / 阿里云 / 腾讯云 DNSPod
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {providers.map((p) => {
            const testRes = testResults[p.id]
            return (
              <div key={p.id} className="card border border-base-300 bg-base-100 shadow-sm">
                <div className="card-body gap-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                        <PlugZap size={18} />
                      </div>
                      <div>
                        <div className="text-sm font-semibold">{p.name}</div>
                        <span className="badge badge-ghost badge-xs mt-0.5">
                          {PROVIDER_LABELS[p.type]}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleSyncDomains(p)}
                        disabled={syncingId === p.id}
                        className="btn btn-ghost btn-xs gap-1"
                        title="拉取该账号下的托管根域名"
                      >
                        <CloudDownload size={13} />
                        {syncingId === p.id ? '同步中…' : '同步域名'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleTest(p)}
                        disabled={testingId === p.id}
                        className="btn btn-ghost btn-xs"
                      >
                        {testingId === p.id ? (
                          <span className="loading loading-spinner loading-xs" />
                        ) : null}
                        {testingId === p.id ? '测试中…' : '连通测试'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setModalState({ open: true, editing: p })}
                        title="编辑"
                        className="btn btn-ghost btn-xs btn-square"
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(p)}
                        title="删除"
                        className="btn btn-ghost btn-xs btn-square text-error/80 hover:text-error"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  <dl className="space-y-1 rounded-box bg-base-200/50 p-3 text-xs">
                    {Object.entries(p.maskedCredentials).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-3">
                        <dt className="text-base-content/55">{k}</dt>
                        <dd className="font-mono">{v}</dd>
                      </div>
                    ))}
                  </dl>

                  <div className="flex flex-wrap gap-2">
                    <span className="badge badge-info badge-soft badge-sm">
                      根域名 × {p.domainCount}
                    </span>
                    <span className="badge badge-outline badge-sm">DDNS 规则 × {p.ddnsCount}</span>
                    <span className="badge badge-outline badge-sm">证书 × {p.certCount}</span>
                  </div>

                  {testRes ? (
                    <div
                      role="alert"
                      className={`alert alert-soft py-2 text-xs ${
                        testRes.ok ? 'alert-success' : 'alert-error'
                      }`}
                    >
                      {testRes.ok ? '✓ ' : '✗ '}
                      {testRes.message}
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {providers.length > 0 ? (
        <div className="text-xs text-base-content/55">
          提示：删除被 DDNS 规则引用的凭据会被拒绝；请先解绑相关规则。需要 DDNS / 证书功能？前往
          <Link to="/ddns" className="link mx-1">
            DDNS
          </Link>
          或
          <Link to="/certificates" className="link mx-1">
            SSL 证书
          </Link>
          页面。
        </div>
      ) : null}

      {modalState.open ? (
        <ProviderFormModal
          key={modalState.editing?.id ?? 'new'}
          editing={modalState.editing}
          onClose={() => setModalState({ open: false, editing: null })}
          onToast={show}
        />
      ) : null}

      <ConfirmModal
        open={deleteTarget !== null}
        title="删除 DNS 服务商凭据"
        message={`确定要删除凭据「${deleteTarget?.name}」吗？使用该凭据的 DDNS 与证书自动续签将立即失效。`}
        confirmText="删除"
        danger
        loading={deleteProvider.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return
          try {
            await deleteProvider.mutateAsync(deleteTarget.id)
            show('凭据已删除')
            setDeleteTarget(null)
          } catch (err) {
            show(err instanceof Error ? err.message : '删除失败', 'error')
          }
        }}
      />
    </div>
  )
}
