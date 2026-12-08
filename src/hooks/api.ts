import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AuthStatusDTO,
  CertificateDTO,
  CertLogDTO,
  CaddyStatusDTO,
  DashboardOverviewDTO,
  DdnsLogDTO,
  DdnsRuleDTO,
  DnsProviderDTO,
  GlobalSettingsDTO,
  ManagedDomainDTO,
  NetworkInterfaceDTO,
  ProxyHostDTO,
  UpdateCheckDTO,
  UpdateGlobalSettingsInput,
  AuditLogDTO,
} from '../lib/schemas'
import { apiRequest } from '../lib/api'

import { authClient } from '../lib/auth-client'

export function useAuthStatus() {
  return useQuery({
    queryKey: ['auth', 'status'],
    queryFn: () => apiRequest<AuthStatusDTO>('/api/auth/me'),
    retry: false,
  })
}

export function useLogout() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await authClient.signOut()
      return { ok: true }
    },
    onSuccess: () => {
      qc.clear()
      window.location.href = '/login'
    },
  })
}

// ===== Dashboard =====
export function useOverview() {
  return useQuery({
    queryKey: ['dashboard', 'overview'],
    queryFn: () => apiRequest<DashboardOverviewDTO>('/api/dashboard/overview'),
    refetchInterval: 30_000,
  })
}

export function useNetworkInterfaces(enabled: boolean) {
  return useQuery({
    ...queryOptions({
      queryKey: ['dashboard', 'interfaces'],
      queryFn: () =>
        apiRequest<{ items: NetworkInterfaceDTO[] }>('/api/dashboard/system/interfaces'),
    }),
    enabled,
  })
}

export function useRefreshPublicIp() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () =>
      apiRequest<{
        publicIp: {
          ipv4: string | null
          ipv6: string | null
          checkedAt: string | null
          mismatch: boolean
          mismatchDetail: string | null
        }
      }>('/api/dashboard/system/refresh-ip', { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['dashboard'] }),
  })
}

// ===== Providers =====
export function useProviders() {
  return useQuery({
    queryKey: ['providers'],
    queryFn: () => apiRequest<{ items: DnsProviderDTO[] }>('/api/providers'),
  })
}

export function useCreateProvider() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: unknown) =>
      apiRequest<{ item: DnsProviderDTO }>('/api/providers', { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['providers'] }),
  })
}

export function useUpdateProvider() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) =>
      apiRequest<{ ok: boolean }>(`/api/providers/${id}`, { method: 'PATCH', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['providers'] }),
  })
}

export function useTestProvider() {
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean; message: string }>(`/api/providers/${id}/test`, {
        method: 'POST',
      }),
  })
}

export function useDeleteProvider() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/providers/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['providers'] })
      qc.invalidateQueries({ queryKey: ['domains'] })
    },
  })
}

// ===== Managed Root Domains =====
export function useDomains() {
  return useQuery({
    queryKey: ['domains'],
    queryFn: () => apiRequest<{ items: ManagedDomainDTO[] }>('/api/domains'),
  })
}

export function useCreateDomain() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { domain: string; providerId: string; remark?: string }) =>
      apiRequest<{ id: string; domain: string }>('/api/domains', { method: 'POST', body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['domains'] })
      qc.invalidateQueries({ queryKey: ['providers'] })
    },
  })
}

export function useSyncProviderDomains() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (providerId: string) =>
      apiRequest<{ total: number; added: number; domains: string[] }>(
        `/api/domains/sync/${providerId}`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['domains'] })
      qc.invalidateQueries({ queryKey: ['providers'] })
    },
  })
}

export function useDeleteDomain() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/domains/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['domains'] })
      qc.invalidateQueries({ queryKey: ['providers'] })
    },
  })
}

// ===== DDNS =====
export function useDdnsRules() {
  return useQuery({
    queryKey: ['ddns'],
    queryFn: () => apiRequest<{ items: DdnsRuleDTO[] }>('/api/ddns'),
    refetchInterval: 20_000,
  })
}

export function useCreateDdnsRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: unknown) =>
      apiRequest<{ item: DdnsRuleDTO }>('/api/ddns', { method: 'POST', body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ddns'] })
      qc.invalidateQueries({ queryKey: ['domains'] })
    },
  })
}

export function useUpdateDdnsRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) =>
      apiRequest<{ item: DdnsRuleDTO }>(`/api/ddns/${id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ddns'] })
      qc.invalidateQueries({ queryKey: ['domains'] })
    },
  })
}

export interface DeleteDdnsRuleResponse {
  ok: boolean
  remoteDeleted: boolean
  deletedCount: number
  skippedShared: boolean
  remoteError: string | null
}

export function useDeleteDdnsRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, deleteRemote = true }: { id: string; deleteRemote?: boolean }) =>
      apiRequest<DeleteDdnsRuleResponse>(
        `/api/ddns/${id}?deleteRemote=${deleteRemote ? 'true' : 'false'}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ddns'] })
      qc.invalidateQueries({ queryKey: ['domains'] })
    },
  })
}

export function useSyncDdnsRule() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ result: { status: string; message: string } }>(`/api/ddns/${id}/sync`, {
        method: 'POST',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ddns'] }),
  })
}

export function useDdnsLogs(ruleId: string | null) {
  return useQuery({
    ...queryOptions({
      queryKey: ['ddns', 'logs', ruleId],
      queryFn: () =>
        apiRequest<{ items: DdnsLogDTO[] }>(`/api/ddns/${ruleId}/logs`),
    }),
    enabled: Boolean(ruleId),
  })
}

// ===== Certificates =====
export function useCertificates() {
  return useQuery({
    queryKey: ['certificates'],
    queryFn: () => apiRequest<{ items: CertificateDTO[] }>('/api/certificates'),
    refetchInterval: 20_000,
  })
}

export function useCreateCertificate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: unknown) =>
      apiRequest<{ item: CertificateDTO; error?: string }>('/api/certificates', {
        method: 'POST',
        body,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['certificates'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useUploadCertificate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: unknown) =>
      apiRequest<{ item: CertificateDTO }>('/api/certificates/upload', {
        method: 'POST',
        body,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['certificates'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useUpdateCertificate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) =>
      apiRequest<{ item: CertificateDTO }>(`/api/certificates/${id}`, { method: 'PATCH', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['certificates'] }),
  })
}

export function useRenewCertificate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ item: CertificateDTO }>(`/api/certificates/${id}/renew`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['certificates'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useDeleteCertificate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/certificates/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['certificates'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useCertLogs(certId: string | null) {
  return useQuery({
    ...queryOptions({
      queryKey: ['certificates', 'logs', certId],
      queryFn: () => apiRequest<{ items: CertLogDTO[] }>(`/api/certificates/${certId}/logs`),
    }),
    enabled: Boolean(certId),
  })
}

// ===== Proxy Hosts =====
export function useProxyHosts() {
  return useQuery({
    queryKey: ['proxies'],
    queryFn: () => apiRequest<{ items: ProxyHostDTO[] }>('/api/proxies'),
  })
}

export function useCreateProxyHost() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: unknown) =>
      apiRequest<{ item: ProxyHostDTO; caddySync: { ok: boolean; error: string | null; warnings: string[] } }>(
        '/api/proxies',
        { method: 'POST', body },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['proxies'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useUpdateProxyHost() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) =>
      apiRequest<{ item: ProxyHostDTO; caddySync: { ok: boolean; error: string | null; warnings: string[] } }>(
        `/api/proxies/${id}`,
        { method: 'PATCH', body },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['proxies'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useDeleteProxyHost() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean; caddySync: { ok: boolean; error: string | null } }>(
        `/api/proxies/${id}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['proxies'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useCaddyPreview() {
  return useQuery({
    queryKey: ['proxies', 'caddy-preview'],
    queryFn: () =>
      apiRequest<{ config: Record<string, unknown>; warnings: string[]; activeRoutesCount: number; loadedCertsCount: number }>(
        '/api/proxies/caddy/preview',
      ),
  })
}

export function useCaddyReload() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () =>
      apiRequest<{
        ok: boolean
        error: string | null
        build?: { activeRoutesCount: number; loadedCertsCount: number; warnings: string[] }
      }>('/api/proxies/caddy/reload', {
        method: 'POST',
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['proxies', 'caddy-preview'] })
    },
  })
}

// ===== Settings =====
export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => apiRequest<{ settings: GlobalSettingsDTO }>('/api/settings'),
  })
}

export function useUpdateSettings() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: UpdateGlobalSettingsInput) =>
      apiRequest<{ settings: GlobalSettingsDTO; caddySync: { ok: boolean; error: string | null } }>(
        '/api/settings',
        { method: 'PUT', body },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['settings'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useAuditLogs() {
  return useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => apiRequest<{ items: AuditLogDTO[] }>('/api/dashboard/audit-logs'),
    refetchInterval: 60_000,
  })
}

export function useChangePassword() {
  return useMutation({
    mutationFn: (body: { currentPassword: string; newPassword: string }) =>
      apiRequest<{ ok: boolean }>('/api/auth/change-password', { method: 'POST', body }),
  })
}

export function useUpdateCheck() {
  return useQuery({
    queryKey: ['system', 'update'],
    queryFn: () => apiRequest<UpdateCheckDTO>('/api/dashboard/system/update'),
    staleTime: 5 * 60 * 1000,
    retry: false,
  })
}

export function useRefreshUpdateCheck() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => apiRequest<UpdateCheckDTO>('/api/dashboard/system/update?force=true'),
    onSuccess: (data) => {
      qc.setQueryData(['system', 'update'], data)
    },
  })
}

export function useApplyUpdate() {
  return useMutation({
    mutationFn: (body: { ghProxy?: string }) =>
      apiRequest<{ ok: boolean; version: string; restarted: boolean }>(
        '/api/dashboard/system/update/apply',
        { method: 'POST', body },
      ),
  })
}
