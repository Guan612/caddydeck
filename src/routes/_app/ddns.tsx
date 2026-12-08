import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { AlertTriangle, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { z } from 'zod'
import {
  Field,
  Modal,
  extractFieldError,
  fieldInputClass,
  fieldSelectClass,
  selectClass,
  toggleClass,
  useToast,
} from '@/components/ui'
import {
  useCreateDdnsRule,
  useDdnsLogs,
  useDdnsRules,
  useDeleteDdnsRule,
  useDomains,
  useNetworkInterfaces,
  useProviders,
  useSyncDdnsRule,
  useUpdateDdnsRule,
} from '@/hooks/api'
import { formatFqdn, formatRelativeTime } from '@/lib/format'
import type { DdnsRuleDTO, DnsProviderDTO, ManagedDomainDTO } from '@/lib/schemas'

export const Route = createFileRoute('/_app/ddns')({
  component: DdnsPage,
})

const DdnsFormSchema = z
  .object({
    name: z.string().trim().min(1, '请输入规则名称').max(80),
    providerId: z.string().min(1, '请选择 DNS 服务商'),
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, '请输入有效根域名，例如 example.com'),
    subdomain: z
      .string()
      .trim()
      .toLowerCase()
      .refine(
        (v) => v === '' || v === '@' || v === '*' || /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(v),
        '子域名格式无效（支持 @、www、home、*）',
      ),
    recordType: z.enum(['A', 'AAAA']),
    ipSource: z.enum(['public_api', 'interface']),
    interfaceName: z.string(),
    ttl: z.number().int().min(60, 'TTL 至少 60 秒').max(86400),
    proxied: z.boolean(),
    intervalSec: z.number().int().min(60, '同步间隔至少 60 秒').max(86400),
    enabled: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.ipSource === 'interface' && !v.interfaceName.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['interfaceName'],
        message: '请选择本机网卡',
      })
    }
  })

function DdnsFormModal(props: {
  editing: DdnsRuleDTO | null
  providers: DnsProviderDTO[]
  managedDomains: ManagedDomainDTO[]
  onClose: () => void
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const createRule = useCreateDdnsRule()
  const updateRule = useUpdateDdnsRule()

  const defaultRoot =
    props.editing?.domain ?? props.managedDomains[0]?.domain ?? ''
  const defaultProviderId =
    props.editing?.providerId ??
    props.managedDomains[0]?.providerId ??
    props.providers[0]?.id ??
    ''
  const hasManagedMatch =
    props.managedDomains.length > 0 &&
    (!props.editing || props.managedDomains.some((d) => d.domain === props.editing?.domain))

  const [manualDomainMode, setManualDomainMode] = useState(!hasManagedMatch)

  const form = useForm({
    defaultValues: {
      name: props.editing?.name ?? '',
      providerId: defaultProviderId,
      domain: defaultRoot,
      subdomain: props.editing?.subdomain ?? '@',
      recordType: (props.editing?.recordType ?? 'A') as 'A' | 'AAAA',
      ipSource: (props.editing?.ipSource ?? 'public_api') as 'public_api' | 'interface',
      interfaceName: props.editing?.interfaceName ?? '',
      ttl: props.editing?.ttl ?? 300,
      proxied: props.editing?.proxied ?? false,
      intervalSec: props.editing?.intervalSec ?? 300,
      enabled: props.editing?.enabled ?? true,
    },
    validators: {
      onSubmit: DdnsFormSchema,
    },
    onSubmit: async ({ value }) => {
      const selectedProvider = props.providers.find((p) => p.id === value.providerId)
      const isCloudflare = selectedProvider?.type === 'cloudflare'
      const payload = {
        name: value.name.trim(),
        providerId: value.providerId,
        domain: value.domain.trim().toLowerCase(),
        subdomain: value.subdomain.trim().toLowerCase() || '@',
        recordType: value.recordType,
        ipSource: value.ipSource,
        interfaceName: value.ipSource === 'interface' ? value.interfaceName : null,
        ttl: Number(value.ttl),
        proxied: isCloudflare ? value.proxied : false,
        intervalSec: Number(value.intervalSec),
        enabled: value.enabled,
      }
      try {
        if (props.editing) {
          await updateRule.mutateAsync({ id: props.editing.id, body: payload })
          props.onToast('规则已更新')
        } else {
          await createRule.mutateAsync(payload)
          props.onToast('规则已创建，稍后自动开始首次同步')
        }
        props.onClose()
      } catch (err) {
        props.onToast(err instanceof Error ? err.message : '保存失败', 'error')
      }
    },
  })

  const handleSelectRootDomain = (nextRoot: string) => {
    form.setFieldValue('domain', nextRoot)
    const found = props.managedDomains.find((d) => d.domain === nextRoot)
    if (found) {
      form.setFieldValue('providerId', found.providerId)
    }
  }

  return (
    <Modal
      open
      title={props.editing ? '编辑 DDNS 规则' : '新建 DDNS 规则'}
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
                form="ddns-form"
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
        id="ddns-form"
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
                <Field label="规则名称" required error={err}>
                  <input
                    className={fieldInputClass(Boolean(err))}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    placeholder="家庭宽带 IPv6"
                  />
                </Field>
              )
            }}
          </form.Field>
          <form.Field name="recordType">
            {(field) => (
              <Field label="记录类型" required>
                <select
                  className={selectClass}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value as 'A' | 'AAAA')}
                >
                  <option value="A">A (IPv4)</option>
                  <option value="AAAA">AAAA (IPv6)</option>
                </select>
              </Field>
            )}
          </form.Field>
        </div>

        {/* Root Domain -> Subdomain Selector */}
        <div className="space-y-2.5 rounded-box border border-base-300 bg-base-200/40 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-base-content/75">
              解析域名（子域名 → 根域名）
            </span>
            {props.managedDomains.length > 0 ? (
              <button
                type="button"
                onClick={() => setManualDomainMode((m) => !m)}
                className="link link-primary text-xs no-underline hover:underline"
              >
                {manualDomainMode ? '切换回选择已有根域名' : '手动输入其他主域名'}
              </button>
            ) : null}
          </div>

          {!manualDomainMode && props.managedDomains.length > 0 ? (
            <>
              <div className="join w-full">
                <form.Field name="subdomain">
                  {(field) => (
                    <input
                      className="input input-sm join-item w-32 font-mono sm:w-36"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      placeholder="@ / home / *"
                    />
                  )}
                </form.Field>
                <span className="btn btn-sm btn-disabled join-item px-2 font-mono text-base-content/60">
                  .
                </span>
                <form.Field name="domain">
                  {(field) => (
                    <select
                      className="select select-sm join-item flex-1 font-mono"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => handleSelectRootDomain(e.target.value)}
                    >
                      <option value="">选择根域名</option>
                      {props.managedDomains.map((d) => (
                        <option key={d.id} value={d.domain}>
                          {d.domain} ({d.providerName})
                        </option>
                      ))}
                    </select>
                  )}
                </form.Field>
              </div>
              <form.Field name="subdomain">
                {(field) => {
                  const err = field.state.meta.isTouched
                    ? extractFieldError(field.state.meta.errors)
                    : null
                  return err ? <p className="text-xs text-error">{err}</p> : null
                }}
              </form.Field>
              <form.Field name="domain">
                {(field) => {
                  const err = field.state.meta.isTouched
                    ? extractFieldError(field.state.meta.errors)
                    : null
                  return err ? <p className="text-xs text-error">{err}</p> : null
                }}
              </form.Field>
            </>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <form.Field name="subdomain">
                {(field) => {
                  const err = field.state.meta.isTouched
                    ? extractFieldError(field.state.meta.errors)
                    : null
                  return (
                    <Field label="子域名" hint="@ 表示根域名" error={err}>
                      <input
                        className={`${fieldInputClass(Boolean(err))} font-mono`}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        placeholder="@ / home / *"
                      />
                    </Field>
                  )
                }}
              </form.Field>
              <form.Field name="domain">
                {(field) => {
                  const err = field.state.meta.isTouched
                    ? extractFieldError(field.state.meta.errors)
                    : null
                  return (
                    <Field label="根域名" required hint="保存后自动纳管" error={err}>
                      <input
                        className={`${fieldInputClass(Boolean(err))} font-mono`}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                        placeholder="example.com"
                      />
                    </Field>
                  )
                }}
              </form.Field>
              <form.Field name="providerId">
                {(field) => {
                  const err = field.state.meta.isTouched
                    ? extractFieldError(field.state.meta.errors)
                    : null
                  return (
                    <Field label="DNS 服务商" required error={err}>
                      <select
                        className={fieldSelectClass(Boolean(err))}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                      >
                        <option value="">请选择</option>
                        {props.providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.type})
                          </option>
                        ))}
                      </select>
                    </Field>
                  )
                }}
              </form.Field>
            </div>
          )}

          <form.Subscribe
            selector={(s) => ({
              domain: s.values.domain,
              subdomain: s.values.subdomain,
              recordType: s.values.recordType,
              providerId: s.values.providerId,
            })}
          >
            {({ domain, subdomain, recordType, providerId }) => {
              const provider = props.providers.find((p) => p.id === providerId)
              if (!domain) return null
              return (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>
                    解析目标：
                    <span className="badge badge-info badge-soft badge-xs ml-1 font-mono">
                      {formatFqdn(domain, subdomain || '@')} ({recordType})
                    </span>
                  </span>
                  {provider ? (
                    <span className="text-base-content/55">
                      凭据：{provider.name} ({provider.type})
                    </span>
                  ) : null}
                </div>
              )
            }}
          </form.Subscribe>
        </div>

        <form.Subscribe
          selector={(s) => ({ ipSource: s.values.ipSource, recordType: s.values.recordType })}
        >
          {({ ipSource, recordType }) => (
            <IpSourceRow form={form} ipSource={ipSource} recordType={recordType} />
          )}
        </form.Subscribe>

        <div className="grid grid-cols-2 gap-3">
          <form.Field name="ttl">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field label="TTL (秒)" error={err}>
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
          <form.Field name="intervalSec">
            {(field) => {
              const err = field.state.meta.isTouched
                ? extractFieldError(field.state.meta.errors)
                : null
              return (
                <Field label="同步间隔 (秒)" error={err}>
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
        </div>

        <form.Subscribe selector={(s) => s.values.providerId}>
          {(providerId) => {
            const isCloudflare =
              props.providers.find((p) => p.id === providerId)?.type === 'cloudflare'
            return (
              <div
                className={`grid gap-3 rounded-box border border-base-300 bg-base-200/60 p-3 ${
                  isCloudflare ? 'grid-cols-2' : 'grid-cols-1'
                }`}
              >
                {isCloudflare ? (
                  <form.Field name="proxied">
                    {(field) => (
                      <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium">
                        <span>Cloudflare 小黄云代理</span>
                        <input
                          type="checkbox"
                          className={toggleClass}
                          checked={field.state.value}
                          onChange={(e) => field.handleChange(e.target.checked)}
                        />
                      </label>
                    )}
                  </form.Field>
                ) : null}
                <form.Field name="enabled">
                  {(field) => (
                    <label className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium">
                      <span>启用该规则</span>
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
            )
          }}
        </form.Subscribe>
      </form>
    </Modal>
  )
}

function IpSourceRow({
  form,
  ipSource,
  recordType,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  form: any
  ipSource: 'public_api' | 'interface'
  recordType: 'A' | 'AAAA'
}) {
  const { data: interfacesData } = useNetworkInterfaces(ipSource === 'interface')

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <form.Field name="ipSource">
        {(field: {
          state: { value: string }
          handleChange: (v: 'public_api' | 'interface') => void
        }) => (
          <Field label="IP 来源" required>
            <select
              className={selectClass}
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value as 'public_api' | 'interface')}
            >
              <option value="public_api">公网 API 探测</option>
              <option value="interface">本机网卡</option>
            </select>
          </Field>
        )}
      </form.Field>
      {ipSource === 'interface' ? (
        <form.Field name="interfaceName">
          {(field: {
            state: { value: string; meta: { isTouched: boolean; errors: ReadonlyArray<unknown> } }
            handleBlur: () => void
            handleChange: (v: string) => void
          }) => {
            const err = field.state.meta.isTouched
              ? extractFieldError(field.state.meta.errors)
              : null
            return (
              <Field
                label="网卡名称"
                required
                error={err}
                hint="网卡上有多个地址时，优先使用系统默认出口地址"
              >
                <select
                  className={fieldSelectClass(Boolean(err))}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                >
                  <option value="">请选择</option>
                  {(interfacesData?.items ?? []).map((n) => {
                    const addrs = recordType === 'AAAA' ? n.ipv6 : n.ipv4
                    const preview =
                      addrs.length > 0
                        ? addrs.slice(0, 2).join(' / ') +
                          (addrs.length > 2 ? ` +${addrs.length - 2}` : '')
                        : `无 ${recordType === 'AAAA' ? 'IPv6' : 'IPv4'} 地址`
                    return (
                      <option key={n.name} value={n.name}>
                        {n.name} ({preview})
                      </option>
                    )
                  })}
                </select>
              </Field>
            )
          }}
        </form.Field>
      ) : null}
    </div>
  )
}

function DdnsPage() {
  const { show, element } = useToast()
  const qc = useQueryClient()
  const { data: rulesData, isLoading } = useDdnsRules()
  const { data: providersData } = useProviders()
  const { data: domainsData } = useDomains()
  const [modalState, setModalState] = useState<{ open: boolean; editing: DdnsRuleDTO | null }>({
    open: false,
    editing: null,
  })
  const [deleteTarget, setDeleteTarget] = useState<DdnsRuleDTO | null>(null)
  const [deleteRemoteDns, setDeleteRemoteDns] = useState(true)
  const [logsRuleId, setLogsRuleId] = useState<string | null>(null)

  const { data: logsData } = useDdnsLogs(logsRuleId)

  const rules = rulesData?.items ?? []
  const providers = providersData?.items ?? []
  const managedDomains = domainsData?.items ?? []
  const deleteRule = useDeleteDdnsRule()
  const syncRule = useSyncDdnsRule()
  const [syncingRuleId, setSyncingRuleId] = useState<string | null>(null)

  const providerMap = new Map(providers.map((p) => [p.id, p]))

  const handleSync = async (rule: DdnsRuleDTO) => {
    setSyncingRuleId(rule.id)
    try {
      const res = await syncRule.mutateAsync(rule.id)
      if (res.result.status === 'error') {
        show(res.result.message, 'error')
      } else {
        show(res.result.message)
      }
    } catch (err) {
      show(err instanceof Error ? err.message : '同步失败', 'error')
    } finally {
      setSyncingRuleId(null)
    }
  }

  const statusBadge = (rule: DdnsRuleDTO) => {
    if (!rule.enabled) return { cls: 'badge-ghost', text: '已停用' }
    if (rule.lastStatus === 'ok') return { cls: 'badge-success badge-soft', text: '正常' }
    if (rule.lastStatus === 'error') return { cls: 'badge-error badge-soft', text: '异常' }
    return { cls: 'badge-ghost', text: '待同步' }
  }

  return (
    <div className="space-y-5">
      {element}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">DDNS 动态解析</h1>
          <p className="mt-1 text-xs text-base-content/60">
            选择已纳管的根域名与子域名前缀，自动将公网 IPv4/IPv6 或本机网卡地址同步到 DNS 服务商
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModalState({ open: true, editing: null })}
          className="btn btn-primary btn-sm gap-1.5"
        >
          <Plus size={15} />
          新建规则
        </button>
      </div>

      {providers.length === 0 ? (
        <div role="alert" className="alert alert-warning alert-soft text-sm">
          <AlertTriangle size={18} />
          <span>尚未配置任何 DNS 服务商凭据，请先前往「DNS 服务商」页面添加。</span>
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100 shadow-sm">
        <table className="table table-zebra">
          <thead>
            <tr>
              <th>规则</th>
              <th>记录</th>
              <th>IP 来源</th>
              <th>状态 / 当前 IP</th>
              <th>最近检查</th>
              <th className="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={6} className="py-12 text-center">
                  <span className="loading loading-spinner loading-sm text-primary" />
                </td>
              </tr>
            ) : rules.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-12 text-center text-sm text-base-content/55">
                  暂无 DDNS 规则，点击右上角「新建规则」开始
                </td>
              </tr>
            ) : (
              rules.map((rule) => {
                const st = statusBadge(rule)
                return (
                  <tr key={rule.id}>
                    <td>
                      <div className="font-semibold">{rule.name}</div>
                      <div className="text-xs text-base-content/55">
                        {providerMap.get(rule.providerId)?.name ?? '已删除凭据'} · {rule.intervalSec}s
                      </div>
                    </td>
                    <td>
                      <div className="font-mono text-xs font-medium text-primary">{rule.fqdn}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-xs text-base-content/60">
                        <span className="badge badge-ghost badge-xs">{rule.recordType}</span>
                        <span>TTL {rule.ttl}</span>
                        {rule.proxied &&
                        providerMap.get(rule.providerId)?.type === 'cloudflare' ? (
                          <span className="badge badge-warning badge-soft badge-xs">CF CDN</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="text-xs text-base-content/75">
                      {rule.ipSource === 'interface' ? `网卡 ${rule.interfaceName}` : '公网 API'}
                    </td>
                    <td>
                      <span className={`badge badge-sm ${st.cls}`}>{st.text}</span>
                      <div className="mt-1 font-mono text-xs text-base-content/75">
                        {rule.lastIp ?? '—'}
                      </div>
                      {rule.lastError ? (
                        <div
                          className="mt-0.5 max-w-56 truncate text-xs text-error"
                          title={rule.lastError}
                        >
                          {rule.lastError}
                        </div>
                      ) : null}
                    </td>
                    <td className="text-xs text-base-content/60">
                      {formatRelativeTime(rule.lastCheckedAt)}
                    </td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => void handleSync(rule)}
                          disabled={syncingRuleId !== null}
                          title="立即同步"
                          className="btn btn-ghost btn-xs btn-square text-success"
                        >
                          {syncingRuleId === rule.id ? (
                            <span className="loading loading-spinner loading-xs" />
                          ) : (
                            <Play size={14} />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setLogsRuleId(rule.id)}
                          className="btn btn-ghost btn-xs"
                        >
                          日志
                        </button>
                        <button
                          type="button"
                          onClick={() => setModalState({ open: true, editing: rule })}
                          title="编辑"
                          className="btn btn-ghost btn-xs btn-square"
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteRemoteDns(true)
                            setDeleteTarget(rule)
                          }}
                          title="删除"
                          className="btn btn-ghost btn-xs btn-square text-error/80 hover:text-error"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      {modalState.open ? (
        <DdnsFormModal
          key={modalState.editing?.id ?? 'new'}
          editing={modalState.editing}
          providers={providers}
          managedDomains={managedDomains}
          onClose={() => setModalState({ open: false, editing: null })}
          onToast={show}
        />
      ) : null}

      <Modal
        open={deleteTarget !== null}
        title="删除 DDNS 规则"
        onClose={() => {
          if (!deleteRule.isPending) setDeleteTarget(null)
        }}
        width="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              disabled={deleteRule.isPending}
              className="btn btn-ghost btn-sm"
            >
              取消
            </button>
            <button
              type="button"
              disabled={deleteRule.isPending}
              className="btn btn-error btn-sm"
              onClick={async () => {
                if (!deleteTarget) return
                try {
                  const res = await deleteRule.mutateAsync({
                    id: deleteTarget.id,
                    deleteRemote: deleteRemoteDns,
                  })
                  if (!deleteRemoteDns) {
                    show('规则已删除（已保留远端 DNS 记录）')
                  } else if (res.skippedShared) {
                    show('规则已删除（存在同记录的其他规则，已保留远端 DNS 记录）', 'info')
                  } else if (res.remoteDeleted) {
                    show(
                      res.deletedCount > 0
                        ? `规则已删除，并已同步删除远端 ${res.deletedCount} 条 ${deleteTarget.recordType} 解析记录`
                        : '规则已删除（DNS 服务商上未找到对应解析记录）',
                    )
                  } else {
                    show(
                      `本地规则已删除，但远端 DNS 记录删除失败: ${res.remoteError ?? '未知错误'}`,
                      'warning',
                    )
                  }
                  setDeleteTarget(null)
                } catch (err) {
                  show(err instanceof Error ? err.message : '删除失败', 'error')
                }
              }}
            >
              {deleteRule.isPending ? <span className="loading loading-spinner loading-xs" /> : null}
              {deleteRule.isPending ? '删除中…' : '确认删除'}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-sm leading-relaxed text-base-content/80">
          <p>
            确定要删除规则「<span className="font-semibold">{deleteTarget?.name}</span>」(
            <span className="font-mono text-primary">{deleteTarget?.fqdn}</span> ·{' '}
            {deleteTarget?.recordType}) 吗？该操作会同时清除同步历史。
          </p>
          <label className="flex cursor-pointer items-center gap-2 rounded-box border border-base-300 bg-base-200/60 px-3 py-2.5 text-xs">
            <input
              type="checkbox"
              className="checkbox checkbox-error checkbox-xs"
              checked={deleteRemoteDns}
              onChange={(e) => setDeleteRemoteDns(e.target.checked)}
            />
            <span>同时删除 DNS 服务商上对应的 {deleteTarget?.recordType} 解析记录</span>
          </label>
        </div>
      </Modal>

      <Modal
        open={logsRuleId !== null}
        title="DDNS 同步历史"
        onClose={() => {
          setLogsRuleId(null)
          void qc.invalidateQueries({ queryKey: ['ddns'] })
        }}
        width="max-w-2xl"
      >
        {(logsData?.items ?? []).length === 0 ? (
          <div className="py-8 text-center text-sm text-base-content/55">暂无同步记录</div>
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
                      log.status === 'error'
                        ? 'badge-error badge-soft'
                        : log.status === 'updated'
                          ? 'badge-success badge-soft'
                          : 'badge-ghost'
                    }`}
                  >
                    {log.status === 'error'
                      ? '失败'
                      : log.status === 'updated'
                        ? '已更新'
                        : '无变化'}
                  </span>
                  <span className="text-base-content/55">{formatRelativeTime(log.createdAt)}</span>
                </div>
                <div className="mt-1.5 text-xs">{log.message}</div>
                <div className="mt-0.5 font-mono text-[11px] text-base-content/55">
                  {log.oldIp ?? '—'} → {log.newIp ?? '—'}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </div>
  )
}
