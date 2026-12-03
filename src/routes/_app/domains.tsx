import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { createFileRoute, Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeftRight,
  CloudDownload,
  Globe,
  Layers,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { z } from 'zod'
import {
  ConfirmModal,
  Field,
  Modal,
  extractFieldError,
  fieldInputClass,
  fieldSelectClass,
  useToast,
} from '@/components/ui'
import {
  useCreateDomain,
  useDeleteDdnsRule,
  useDeleteDomain,
  useDomains,
  useProviders,
  useSyncProviderDomains,
} from '@/hooks/api'
import type { DnsProviderDTO, ManagedDomainDTO } from '@/lib/schemas'

export const Route = createFileRoute('/_app/domains')({
  component: DomainsPage,
})

const AddDomainFormSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, '请输入有效根域名，例如 example.com'),
  providerId: z.string().min(1, '请选择 DNS 服务商凭据'),
  remark: z.string().trim().max(120),
})

function AddDomainModal(props: {
  providers: DnsProviderDTO[]
  onClose: () => void
  onToast: (msg: string, kind?: 'success' | 'error') => void
}) {
  const createDomain = useCreateDomain()

  const form = useForm({
    defaultValues: {
      domain: '',
      providerId: props.providers[0]?.id ?? '',
      remark: '',
    },
    validators: {
      onSubmit: AddDomainFormSchema,
    },
    onSubmit: async ({ value }) => {
      try {
        await createDomain.mutateAsync({
          domain: value.domain.trim().toLowerCase(),
          providerId: value.providerId,
          remark: value.remark.trim(),
        })
        props.onToast(`已添加根域名 ${value.domain.trim().toLowerCase()}`)
        props.onClose()
      } catch (err) {
        props.onToast(err instanceof Error ? err.message : '添加失败', 'error')
      }
    },
  })

  return (
    <Modal
      open
      title="添加托管根域名"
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
                form="add-domain-form"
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
        id="add-domain-form"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void form.handleSubmit()
        }}
        className="space-y-3.5"
      >
        <form.Field name="domain">
          {(field) => {
            const err = field.state.meta.isTouched
              ? extractFieldError(field.state.meta.errors)
              : null
            return (
              <Field
                label="根域名"
                required
                hint="添加后可在 DDNS、SSL 证书与反向代理中直接选择该根域名并组合子域名"
                error={err}
              >
                <input
                  className={fieldInputClass(Boolean(err))}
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
              <Field label="关联 DNS 服务商凭据" required error={err}>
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
        <form.Field name="remark">
          {(field) => (
            <Field label="备注（可选）">
              <input
                className={fieldInputClass()}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                placeholder="家庭宽带主域名"
              />
            </Field>
          )}
        </form.Field>
      </form>
    </Modal>
  )
}

function DomainsPage() {
  const { show, element } = useToast()
  const { data: domainsData, isLoading } = useDomains()
  const { data: providersData } = useProviders()
  const syncProviderDomains = useSyncProviderDomains()
  const deleteDomain = useDeleteDomain()
  const deleteDdnsRule = useDeleteDdnsRule()

  const [addOpen, setAddOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ManagedDomainDTO | null>(null)
  const [deleteSubTarget, setDeleteSubTarget] = useState<{
    id: string
    name: string
    fqdn: string
    recordType: 'A' | 'AAAA'
  } | null>(null)
  const [deleteSubRemoteDns, setDeleteSubRemoteDns] = useState(true)
  const [syncingProviderId, setSyncingProviderId] = useState<string | null>(null)

  const domains = domainsData?.items ?? []
  const providers = providersData?.items ?? []

  const handleSyncFromProvider = async (provider: DnsProviderDTO) => {
    setSyncingProviderId(provider.id)
    try {
      const res = await syncProviderDomains.mutateAsync(provider.id)
      show(`从「${provider.name}」发现 ${res.total} 个域名，新增 ${res.added} 个`)
    } catch (err) {
      show(err instanceof Error ? err.message : '拉取域名失败', 'error')
    } finally {
      setSyncingProviderId(null)
    }
  }

  return (
    <div className="space-y-5">
      {element}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">域名管理</h1>
          <p className="mt-1 text-xs text-base-content/60">
            按「根域名 → 子域名」统一打通 DDNS 动态解析、泛域名 SSL 证书与反向代理站点，告别重复输入
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {providers.length === 1 ? (
            <button
              type="button"
              onClick={() => handleSyncFromProvider(providers[0])}
              disabled={syncingProviderId !== null}
              className="btn btn-outline btn-sm gap-1.5"
            >
              <CloudDownload size={14} />
              {syncingProviderId ? '同步中…' : `从 ${providers[0].name} 同步域名`}
            </button>
          ) : providers.length > 1 ? (
            <div className="dropdown dropdown-end">
              <div tabIndex={0} role="button" className="btn btn-outline btn-sm gap-1.5">
                <CloudDownload size={14} />
                {syncingProviderId ? '同步中…' : '从服务商同步域名'}
              </div>
              <ul
                tabIndex={0}
                className="dropdown-content menu z-40 mt-2 w-52 rounded-box border border-base-300 bg-base-100 p-1.5 shadow-xl"
              >
                {providers.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      disabled={syncingProviderId !== null}
                      onClick={() => handleSyncFromProvider(p)}
                    >
                      {p.name} ({p.type})
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => setAddOpen(true)}
            disabled={providers.length === 0}
            className="btn btn-primary btn-sm gap-1.5"
          >
            <Plus size={15} />
            手动添加根域名
          </button>
        </div>
      </div>

      {providers.length === 0 ? (
        <div role="alert" className="alert alert-warning alert-soft text-sm">
          <AlertTriangle size={18} />
          <span>
            请先添加一个 DNS 服务商凭据，随后即可一键同步域名并在全站复用。
            <Link to="/providers" className="link ml-1 font-medium">
              前往添加 →
            </Link>
          </span>
        </div>
      ) : null}

      {isLoading ? (
        <div className="flex justify-center py-16">
          <span className="loading loading-spinner loading-md text-primary" />
        </div>
      ) : domains.length === 0 ? (
        <div className="card border border-base-300 bg-base-100">
          <div className="card-body items-center gap-3 py-14 text-center">
            <Layers size={32} className="text-base-content/30" />
            <div className="text-sm text-base-content/60">
              尚未纳管任何根域名。点击右上角「从服务商同步域名」或「手动添加根域名」即可在 DDNS、证书与反代中全局联动。
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {domains.map((dom) => (
            <div key={dom.id} className="card border border-base-300 bg-base-100 shadow-sm">
              <div className="card-body gap-4 p-5">
                {/* Root Domain Header */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/15 text-primary">
                      <Layers size={20} />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-base font-bold">{dom.domain}</span>
                        <span className="badge badge-info badge-soft badge-sm">
                          {dom.providerName} ({dom.providerType})
                        </span>
                      </div>
                      {dom.remark ? (
                        <div className="mt-0.5 text-xs text-base-content/55">{dom.remark}</div>
                      ) : null}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(dom)}
                    title="移除根域名"
                    className="btn btn-ghost btn-xs btn-square text-error/70 hover:text-error"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>

                {/* Linked Resources: Certs / DDNS / Proxies */}
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                  {/* Certificates */}
                  <div className="rounded-box border border-base-300 bg-base-200/40 p-3.5">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <ShieldCheck size={14} className="text-success" />
                        SSL 证书 ({dom.certificates.length})
                      </span>
                      <Link
                        to="/certificates"
                        className="link link-primary text-xs no-underline hover:underline"
                      >
                        管理 →
                      </Link>
                    </div>
                    {dom.certificates.length === 0 ? (
                      <div className="text-xs text-base-content/50">
                        尚未申请证书（建议申请 `*.{dom.domain}` 泛域名证书）
                      </div>
                    ) : (
                      <ul className="space-y-1.5">
                        {dom.certificates.map((cert) => (
                          <li key={cert.id} className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-medium">{cert.name}</span>
                            <span
                              className={`badge badge-xs shrink-0 ${
                                cert.status === 'active'
                                  ? 'badge-success badge-soft'
                                  : cert.status === 'expiring'
                                    ? 'badge-warning badge-soft'
                                    : cert.status === 'error'
                                      ? 'badge-error badge-soft'
                                      : 'badge-ghost'
                              }`}
                            >
                              {cert.status === 'active'
                                ? `${cert.daysRemaining ?? '?'}天`
                                : cert.status}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* DDNS Rules */}
                  <div className="rounded-box border border-base-300 bg-base-200/40 p-3.5">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <Globe size={14} className="text-info" />
                        DDNS 子域名 ({dom.ddnsRules.length})
                      </span>
                      <Link
                        to="/ddns"
                        className="link link-primary text-xs no-underline hover:underline"
                      >
                        管理 →
                      </Link>
                    </div>
                    {dom.ddnsRules.length === 0 ? (
                      <div className="text-xs text-base-content/50">暂无 DDNS 动态解析规则</div>
                    ) : (
                      <ul className="space-y-1.5">
                        {dom.ddnsRules.map((rule) => (
                          <li key={rule.id} className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-mono">
                              {rule.subdomain === '@' ? '@' : rule.subdomain}
                              <span className="opacity-50">.{dom.domain}</span>
                            </span>
                            <span className="flex items-center gap-1 shrink-0">
                              <span className="badge badge-ghost badge-xs">{rule.recordType}</span>
                              <span
                                className={`badge badge-xs ${
                                  rule.lastStatus === 'ok'
                                    ? 'badge-success badge-soft'
                                    : rule.lastStatus === 'error'
                                      ? 'badge-error badge-soft'
                                      : 'badge-ghost'
                                }`}
                              >
                                {rule.lastIp ? rule.lastIp.slice(0, 15) : '待同步'}
                              </span>
                              <button
                                type="button"
                                title={`删除子域名 ${rule.fqdn} 及对应 DNS 记录`}
                                onClick={() => {
                                  setDeleteSubRemoteDns(true)
                                  setDeleteSubTarget({
                                    id: rule.id,
                                    name: rule.name,
                                    fqdn: rule.fqdn,
                                    recordType: rule.recordType,
                                  })
                                }}
                                className="btn btn-ghost btn-xs btn-square h-5 min-h-0 w-5 text-error/70 hover:text-error"
                              >
                                <Trash2 size={11} />
                              </button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Proxy Subdomains */}
                  <div className="rounded-box border border-base-300 bg-base-200/40 p-3.5">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <ArrowLeftRight size={14} className="text-primary" />
                        反向代理站点 ({dom.proxyHosts.length})
                      </span>
                      <Link
                        to="/proxies"
                        className="link link-primary text-xs no-underline hover:underline"
                      >
                        管理 →
                      </Link>
                    </div>
                    {dom.proxyHosts.length === 0 ? (
                      <div className="text-xs text-base-content/50">暂无关联的反代子域名</div>
                    ) : (
                      <ul className="space-y-1.5">
                        {dom.proxyHosts.map((host) => (
                          <li key={host.id} className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-mono text-primary">
                              {host.domains[0]}
                            </span>
                            <span className="badge badge-ghost badge-xs shrink-0 font-mono">
                              :{host.effectiveHttpsPort}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {addOpen ? (
        <AddDomainModal
          providers={providers}
          onClose={() => setAddOpen(false)}
          onToast={show}
        />
      ) : null}

      <ConfirmModal
        open={deleteTarget !== null}
        title="移除托管根域名"
        message={`确定从根域名列表中移除「${deleteTarget?.domain}」吗？不会删除已创建的 DDNS 规则、证书或反向代理站点。`}
        confirmText="移除"
        danger
        loading={deleteDomain.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return
          try {
            await deleteDomain.mutateAsync(deleteTarget.id)
            show('已移除根域名')
            setDeleteTarget(null)
          } catch (err) {
            show(err instanceof Error ? err.message : '移除失败', 'error')
          }
        }}
      />

      <Modal
        open={deleteSubTarget !== null}
        title="删除子域名 DDNS 规则"
        onClose={() => {
          if (!deleteDdnsRule.isPending) setDeleteSubTarget(null)
        }}
        width="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setDeleteSubTarget(null)}
              disabled={deleteDdnsRule.isPending}
              className="btn btn-ghost btn-sm"
            >
              取消
            </button>
            <button
              type="button"
              disabled={deleteDdnsRule.isPending}
              className="btn btn-error btn-sm"
              onClick={async () => {
                if (!deleteSubTarget) return
                try {
                  const res = await deleteDdnsRule.mutateAsync({
                    id: deleteSubTarget.id,
                    deleteRemote: deleteSubRemoteDns,
                  })
                  if (!deleteSubRemoteDns) {
                    show('子域名规则已删除（已保留远端 DNS 记录）')
                  } else if (res.skippedShared) {
                    show('子域名规则已删除（存在同记录的其他规则，已保留远端 DNS 记录）', 'info')
                  } else if (res.remoteDeleted) {
                    show(
                      res.deletedCount > 0
                        ? `子域名已删除，并已同步删除远端 ${res.deletedCount} 条 ${deleteSubTarget.recordType} 记录`
                        : '子域名已删除（DNS 服务商上未找到对应记录）',
                    )
                  } else {
                    show(
                      `本地规则已删除，但远端 DNS 记录删除失败: ${res.remoteError ?? '未知错误'}`,
                      'warning',
                    )
                  }
                  setDeleteSubTarget(null)
                } catch (err) {
                  show(err instanceof Error ? err.message : '删除失败', 'error')
                }
              }}
            >
              {deleteDdnsRule.isPending ? (
                <span className="loading loading-spinner loading-xs" />
              ) : null}
              {deleteDdnsRule.isPending ? '删除中…' : '确认删除'}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-sm leading-relaxed text-base-content/80">
          <p>
            确定要删除子域名规则「<span className="font-semibold">{deleteSubTarget?.name}</span>」(
            <span className="font-mono text-primary">{deleteSubTarget?.fqdn}</span> ·{' '}
            {deleteSubTarget?.recordType}) 吗？
          </p>
          <label className="flex cursor-pointer items-center gap-2 rounded-box border border-base-300 bg-base-200/60 px-3 py-2.5 text-xs">
            <input
              type="checkbox"
              className="checkbox checkbox-error checkbox-xs"
              checked={deleteSubRemoteDns}
              onChange={(e) => setDeleteSubRemoteDns(e.target.checked)}
            />
            <span>同时删除 DNS 服务商上对应的 {deleteSubTarget?.recordType} 解析记录</span>
          </label>
        </div>
      </Modal>
    </div>
  )
}
