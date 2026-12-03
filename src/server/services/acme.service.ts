import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import path from 'node:path'
import acme from 'acme-client'
import { desc, eq } from 'drizzle-orm'
import { computeDaysRemaining } from '@/lib/format'
import type { CaProvider, CertLogDTO, CertificateDTO } from '@/lib/schemas'
import { getConfig } from '@/server/config'
import {
  certLogs,
  certificates,
  dnsProviders,
  getDb,
  getGlobalSettings,
  newId,
  nowIso,
  type CertificateRecord,
} from '@/server/db'
import { ensureSecureDir, ensureSecureFile } from '@/server/db/crypto'
import { getDnsProviderAdapterById } from '@/server/providers/dns'
import { syncCaddyConfig } from './caddy.service'

const inFlightCerts = new Set<string>()
const http01Challenges = new Map<string, string>()
let acmeRenewalTimer: NodeJS.Timeout | null = null

export function getHttp01ChallengeResponse(token: string): string | null {
  return http01Challenges.get(token) ?? null
}

export function setHttp01ChallengeForTests(token: string, value: string | null): void {
  if (value === null) {
    http01Challenges.delete(token)
  } else {
    http01Challenges.set(token, value)
  }
}

export interface ParsedCertInfo {
  domains: string[]
  issuer: string
  notBefore: string
  notAfter: string
}

export function parseAndValidatePemPair(certPem: string, keyPem: string): ParsedCertInfo {
  const trimmedCert = certPem.trim()
  const trimmedKey = keyPem.trim()

  let x509: crypto.X509Certificate
  try {
    x509 = new crypto.X509Certificate(trimmedCert)
  } catch (err) {
    throw new Error(`证书 PEM 解析失败: ${err instanceof Error ? err.message : String(err)}`)
  }

  let privateKey: crypto.KeyObject
  try {
    privateKey = crypto.createPrivateKey(trimmedKey)
  } catch (err) {
    throw new Error(`私钥 PEM 解析失败: ${err instanceof Error ? err.message : String(err)}`)
  }

  // Verify the private key matches the leaf certificate public key
  const certPubDer = x509.publicKey.export({ type: 'spki', format: 'der' })
  const keyPubDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' })
  if (!Buffer.from(certPubDer).equals(Buffer.from(keyPubDer))) {
    throw new Error('证书与私钥不匹配，请检查是否配对')
  }

  const domains = new Set<string>()
  if (x509.subjectAltName) {
    for (const part of x509.subjectAltName.split(',')) {
      const clean = part.trim()
      if (clean.startsWith('DNS:')) {
        domains.add(clean.slice(4).trim().toLowerCase())
      }
    }
  }
  if (domains.size === 0 && x509.subject) {
    const cnMatch = x509.subject.match(/CN=([^\n,]+)/)
    if (cnMatch?.[1]) {
      domains.add(cnMatch[1].trim().toLowerCase())
    }
  }

  const issuerCn = x509.issuer.match(/CN=([^\n,]+)/)?.[1]?.trim()
  const issuerO = x509.issuer.match(/O=([^\n,]+)/)?.[1]?.trim()
  const issuer = issuerCn || issuerO || x509.issuer || 'Unknown CA'

  return {
    domains: Array.from(domains),
    issuer,
    notBefore: new Date(x509.validFrom).toISOString(),
    notAfter: new Date(x509.validTo).toISOString(),
  }
}

export function writeCertFilesAtomically(
  certId: string,
  certPem: string,
  keyPem: string,
): { certPath: string; keyPath: string } {
  const cfg = getConfig()
  const dir = path.join(cfg.certsDir, certId)
  ensureSecureDir(dir)

  const certPath = path.join(dir, 'fullchain.pem')
  const keyPath = path.join(dir, 'privkey.pem')
  const tmpCert = `${certPath}.tmp`
  const tmpKey = `${keyPath}.tmp`

  fs.writeFileSync(tmpCert, certPem.trim() + '\n', { mode: 0o644 })
  fs.writeFileSync(tmpKey, keyPem.trim() + '\n', { mode: 0o600 })
  fs.renameSync(tmpCert, certPath)
  fs.renameSync(tmpKey, keyPath)
  ensureSecureFile(keyPath)

  return { certPath, keyPath }
}

export function removeCertFiles(certId: string): void {
  const cfg = getConfig()
  const dir = path.join(cfg.certsDir, certId)
  fs.rmSync(dir, { recursive: true, force: true })
}

export function mapCertificateToDTO(
  row: CertificateRecord,
  providerName?: string | null,
): CertificateDTO {
  const daysRemaining = computeDaysRemaining(row.notAfter)
  let effectiveStatus = row.status
  if (
    effectiveStatus === 'active' &&
    daysRemaining !== null &&
    daysRemaining <= row.renewBeforeDays
  ) {
    effectiveStatus = 'expiring'
  }

  return {
    id: row.id,
    name: row.name,
    domains: row.domains,
    challengeType: row.challengeType,
    providerId: row.providerId,
    providerName: providerName ?? null,
    caProvider: row.caProvider,
    autoRenew: row.autoRenew,
    renewBeforeDays: row.renewBeforeDays,
    status: effectiveStatus,
    issuer: row.issuer,
    notBefore: row.notBefore,
    notAfter: row.notAfter,
    daysRemaining,
    lastError: row.lastError,
    lastRenewedAt: row.lastRenewedAt,
    certPath: row.certPath,
    keyPath: row.keyPath,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function listCertificates(): Promise<CertificateDTO[]> {
  const db = getDb()
  const [certs, providers] = await Promise.all([
    db.select().from(certificates).orderBy(desc(certificates.createdAt)),
    db.select().from(dnsProviders),
  ])
  const providerMap = new Map(providers.map((p) => [p.id, p.name]))
  return certs.map((c) => mapCertificateToDTO(c, c.providerId ? providerMap.get(c.providerId) : null))
}

export async function listCertLogs(certId: string, limit = 50): Promise<CertLogDTO[]> {
  const db = getDb()
  return db
    .select()
    .from(certLogs)
    .where(eq(certLogs.certificateId, certId))
    .orderBy(desc(certLogs.createdAt))
    .limit(limit)
}

function getAcmeDirectoryUrl(ca: CaProvider): string {
  switch (ca) {
    case 'letsencrypt':
      return acme.directory.letsencrypt.production
    case 'letsencrypt_staging':
      return acme.directory.letsencrypt.staging
    case 'zerossl':
      return acme.directory.zerossl.production
  }
}

async function getOrCreateAccountKey(ca: CaProvider): Promise<Buffer> {
  const cfg = getConfig()
  ensureSecureDir(cfg.acmeDir)
  const keyPath = path.join(cfg.acmeDir, `${ca}-account.key`)
  if (fs.existsSync(keyPath)) {
    ensureSecureFile(keyPath)
    return fs.readFileSync(keyPath)
  }
  const key = await acme.crypto.createPrivateKey()
  fs.writeFileSync(keyPath, key, { mode: 0o600 })
  ensureSecureFile(keyPath)
  return key
}

async function waitForDnsTxtPropagation(
  fqdn: string,
  expectedValue: string,
  timeoutSec: number,
  extraDelaySec: number,
): Promise<void> {
  const resolver = new dns.Resolver()
  resolver.setServers(['1.1.1.1', '223.5.5.5', '8.8.8.8'])

  const deadline = Date.now() + timeoutSec * 1000
  while (Date.now() < deadline) {
    try {
      const records = await resolver.resolveTxt(fqdn)
      const flattened = records.map((chunks) => chunks.join(''))
      if (flattened.includes(expectedValue)) {
        if (extraDelaySec > 0) {
          await new Promise((r) => setTimeout(r, extraDelaySec * 1000))
        }
        return
      }
    } catch {
      // NXDOMAIN / SERVFAIL while propagating
    }
    await new Promise((r) => setTimeout(r, 5000))
  }
  // Do not hard-fail if local DNS blocks UDP 53; let ACME CA attempt authoritative validation
}

export async function issueOrRenewCertificate(
  certId: string,
  action: 'issue' | 'renew' = 'issue',
): Promise<CertificateDTO> {
  const db = getDb()
  const rows = await db.select().from(certificates).where(eq(certificates.id, certId)).limit(1)
  if (rows.length === 0) {
    throw new Error(`未找到证书记录 (${certId})`)
  }
  const cert = rows[0]

  if (cert.challengeType === 'manual') {
    throw new Error('手动上传的证书不支持 ACME 自动续签，请重新上传新证书')
  }

  if (inFlightCerts.has(certId)) {
    throw new Error('该证书正在签发或续签中，请稍候')
  }

  inFlightCerts.add(certId)
  const settings = await getGlobalSettings()

  await db
    .update(certificates)
    .set({ status: 'issuing', lastError: null, updatedAt: nowIso() })
    .where(eq(certificates.id, certId))

  const createdTxtRecords = new Map<string, { recordId: string; zoneDomain: string }>()

  try {
    if (cert.challengeType === 'dns-01' && !cert.providerId) {
      throw new Error('DNS-01 证书必须关联一个 DNS 服务商凭据')
    }

    const dnsAdapter =
      cert.challengeType === 'dns-01' && cert.providerId
        ? (await getDnsProviderAdapterById(cert.providerId)).adapter
        : null

    const accountKey = await getOrCreateAccountKey(cert.caProvider)
    const clientOptions: {
      directoryUrl: string
      accountKey: Buffer
      externalAccountBinding?: { kid: string; hmacKey: string }
    } = {
      directoryUrl: getAcmeDirectoryUrl(cert.caProvider),
      accountKey,
    }

    if (cert.caProvider === 'zerossl') {
      if (!settings.zerosslEabKid || !settings.zerosslEabHmacKey) {
        throw new Error('使用 ZeroSSL 前请先在系统设置中填写 ZeroSSL EAB KID 与 HMAC Key')
      }
      clientOptions.externalAccountBinding = {
        kid: settings.zerosslEabKid,
        hmacKey: settings.zerosslEabHmacKey,
      }
    }

    const client = new acme.Client(clientOptions)
    const [keyBuf, csrBuf] = await acme.crypto.createCsr({
      commonName: cert.domains[0],
      altNames: cert.domains,
    })

    const certPem = await client.auto({
      csr: csrBuf,
      email: settings.acmeEmail || undefined,
      termsOfServiceAgreed: true,
      challengePriority: [cert.challengeType],
      challengeCreateFn: async (authz, challenge, keyAuthorization) => {
        if (challenge.type === 'dns-01') {
          if (!dnsAdapter) throw new Error('缺少 DNS 服务商适配器')
          const identifier = authz.identifier.value.replace(/^\*\./, '')
          const fqdn = `_acme-challenge.${identifier}`
          const created = await dnsAdapter.createTxtRecord({
            fqdn,
            value: keyAuthorization,
            hintDomain: identifier,
          })
          createdTxtRecords.set(`${fqdn}:${keyAuthorization}`, created)
          await waitForDnsTxtPropagation(
            fqdn,
            keyAuthorization,
            settings.acmeDnsPropagationTimeoutSec,
            settings.acmeDnsPropagationDelaySec,
          )
        } else if (challenge.type === 'http-01') {
          http01Challenges.set(challenge.token, keyAuthorization)
        }
      },
      challengeRemoveFn: async (authz, challenge, keyAuthorization) => {
        if (challenge.type === 'dns-01' && dnsAdapter) {
          const identifier = authz.identifier.value.replace(/^\*\./, '')
          const fqdn = `_acme-challenge.${identifier}`
          const mapKey = `${fqdn}:${keyAuthorization}`
          const rec = createdTxtRecords.get(mapKey)
          if (rec) {
            await dnsAdapter.deleteTxtRecord({
              fqdn,
              recordId: rec.recordId,
              zoneDomain: rec.zoneDomain,
            })
            createdTxtRecords.delete(mapKey)
          }
        } else if (challenge.type === 'http-01') {
          http01Challenges.delete(challenge.token)
        }
      },
    })

    const keyPem = keyBuf.toString('utf8')
    const parsed = parseAndValidatePemPair(certPem, keyPem)
    const { certPath, keyPath } = writeCertFilesAtomically(certId, certPem, keyPem)
    const finishedAt = nowIso()

    await db
      .update(certificates)
      .set({
        status: 'active',
        issuer: parsed.issuer,
        notBefore: parsed.notBefore,
        notAfter: parsed.notAfter,
        lastError: null,
        lastRenewedAt: finishedAt,
        certPath,
        keyPath,
        updatedAt: finishedAt,
      })
      .where(eq(certificates.id, certId))

    await db.insert(certLogs).values({
      id: newId('clog'),
      certificateId: certId,
      action,
      status: 'success',
      message: `${action === 'issue' ? '签发' : '续签'}成功 (${parsed.issuer})，有效期至 ${parsed.notAfter.slice(0, 10)}`,
      createdAt: finishedAt,
    })

    // Trigger live Caddy TLS hot reload
    await syncCaddyConfig()

    const updated = (await db.select().from(certificates).where(eq(certificates.id, certId)))[0]
    return mapCertificateToDTO(updated)
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    const failedAt = nowIso()

    // Best-effort cleanup of any leftover TXT records
    if (createdTxtRecords.size > 0 && cert.providerId) {
      try {
        const { adapter } = await getDnsProviderAdapterById(cert.providerId)
        for (const [k, rec] of createdTxtRecords.entries()) {
          const fqdn = k.split(':')[0]
          await adapter.deleteTxtRecord({ fqdn, recordId: rec.recordId, zoneDomain: rec.zoneDomain })
        }
      } catch {
        // ignore cleanup errors
      }
    }

    await db
      .update(certificates)
      .set({
        status: cert.certPath ? 'expiring' : 'error',
        lastError: errMsg,
        updatedAt: failedAt,
      })
      .where(eq(certificates.id, certId))

    await db.insert(certLogs).values({
      id: newId('clog'),
      certificateId: certId,
      action,
      status: 'error',
      message: errMsg,
      createdAt: failedAt,
    })

    throw new Error(errMsg)
  } finally {
    inFlightCerts.delete(certId)
  }
}

export async function uploadManualCertificate(params: {
  name: string
  certPem: string
  keyPem: string
}): Promise<CertificateDTO> {
  const parsed = parseAndValidatePemPair(params.certPem, params.keyPem)
  if (parsed.domains.length === 0) {
    throw new Error('未能从证书中解析出有效的域名 (SAN / CN)')
  }

  const certId = newId('cert')
  const { certPath, keyPath } = writeCertFilesAtomically(certId, params.certPem, params.keyPem)
  const now = nowIso()
  const daysLeft = computeDaysRemaining(parsed.notAfter)
  const status = daysLeft !== null && daysLeft <= 30 ? 'expiring' : 'active'

  const db = getDb()
  await db.insert(certificates).values({
    id: certId,
    name: params.name,
    domains: parsed.domains,
    challengeType: 'manual',
    providerId: null,
    caProvider: 'letsencrypt',
    autoRenew: false,
    renewBeforeDays: 30,
    status,
    issuer: parsed.issuer,
    notBefore: parsed.notBefore,
    notAfter: parsed.notAfter,
    lastError: null,
    lastRenewedAt: now,
    certPath,
    keyPath,
    createdAt: now,
    updatedAt: now,
  })

  await db.insert(certLogs).values({
    id: newId('clog'),
    certificateId: certId,
    action: 'upload',
    status: 'success',
    message: `手动导入证书成功，覆盖域名: ${parsed.domains.join(', ')}`,
    createdAt: now,
  })

  await syncCaddyConfig()
  const row = (await db.select().from(certificates).where(eq(certificates.id, certId)))[0]
  return mapCertificateToDTO(row)
}

export function shouldAutoRenewCert(cert: CertificateRecord): boolean {
  if (!cert.autoRenew || cert.challengeType === 'manual') return false
  if (cert.status === 'issuing') return false
  if (!cert.notAfter) return false
  const daysLeft = computeDaysRemaining(cert.notAfter)
  return daysLeft !== null && daysLeft <= cert.renewBeforeDays
}

export async function checkAndRenewExpiringCertificates(): Promise<void> {
  const db = getDb()
  const allCerts = await db.select().from(certificates)
  for (const cert of allCerts) {
    if (shouldAutoRenewCert(cert)) {
      try {
        await issueOrRenewCertificate(cert.id, 'renew')
      } catch (err) {
        console.error(`[ACME] 证书 ${cert.name} 自动续签失败:`, err)
      }
    }
  }
}

export function startAcmeRenewalScheduler(): void {
  if (acmeRenewalTimer) return
  // Check every 6 hours
  acmeRenewalTimer = setInterval(() => {
    void checkAndRenewExpiringCertificates()
  }, 6 * 60 * 60 * 1000)
  acmeRenewalTimer.unref?.()
}

export function stopAcmeRenewalScheduler(): void {
  if (acmeRenewalTimer) {
    clearInterval(acmeRenewalTimer)
    acmeRenewalTimer = null
  }
}
