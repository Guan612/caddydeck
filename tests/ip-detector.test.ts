import { describe, expect, it } from 'vitest'
import { loadConfig } from '@/server/config'
import { detectPublicIp, pickInterfaceAddress } from '@/server/services/ip-detector'

describe('pickInterfaceAddress', () => {
  it('returns null when the interface has no usable address', () => {
    expect(pickInterfaceAddress([], '2001:db8::1', 'AAAA')).toBeNull()
  })

  it('returns the only candidate', () => {
    expect(pickInterfaceAddress(['203.0.113.7'], null, 'A')).toBe('203.0.113.7')
  })

  it('skips the deprecated address of an old IPv6 prefix', () => {
    // After a prefix change the old address stays on the NIC and is listed first
    expect(
      pickInterfaceAddress(
        ['2001:db8:aaaa:1::1', '2001:db8:bbbb:2::1'],
        '2001:db8:bbbb:2::1',
        'AAAA',
      ),
    ).toBe('2001:db8:bbbb:2::1')
  })

  it('keeps the stable address in the preferred prefix instead of a temporary one', () => {
    // Windows: stable + temporary addresses share the same /64, stable is listed first
    expect(
      pickInterfaceAddress(
        ['2409:8a62:2d4:5590:2eb:8c0d:94cd:f624', '2409:8a62:2d4:5590:4163:7efd:2e02:1ebe'],
        '2409:8a62:2d4:5590:4163:7efd:2e02:1ebe',
        'AAAA',
      ),
    ).toBe('2409:8a62:2d4:5590:2eb:8c0d:94cd:f624')
  })

  it('expands compressed IPv6 before comparing prefixes', () => {
    expect(
      pickInterfaceAddress(['2001:db8::2', '2001:db8:0:1::3'], '2001:db8:0:1::9', 'AAAA'),
    ).toBe('2001:db8:0:1::3')
  })

  it('falls back to the first candidate when the preferred address belongs to another NIC', () => {
    expect(pickInterfaceAddress(['192.168.1.10', '192.168.1.11'], '203.0.113.9', 'A')).toBe(
      '192.168.1.10',
    )
    expect(pickInterfaceAddress(['2001:db8::10', '2001:db8::11'], '2a00:1450::1', 'AAAA')).toBe(
      '2001:db8::10',
    )
  })
})

function stubFetch(map: Record<string, string | null>) {
  return (async (url: string | URL) => {
    const answer = map[String(url)]
    if (answer === null) throw new Error('network unreachable')
    return new Response(answer, { status: 200 })
  }) as unknown as typeof globalThis.fetch
}

const V4 = ['https://v4a.example/', 'https://v4b.example/', 'https://v4c.example/']
const V6 = ['https://v6a.example/', 'https://v6b.example/', 'https://v6c.example/']

describe('detectPublicIp', () => {
  it('returns the address every endpoint agrees on', async () => {
    const probe = await detectPublicIp(
      'A',
      stubFetch(Object.fromEntries(V4.map((u) => [u, '203.0.113.7']))),
      V4,
    )
    expect(probe.ip).toBe('203.0.113.7')
    expect(probe.conflict).toBe(false)
    expect(probe.results.every((r) => r.ip === '203.0.113.7')).toBe(true)
  })

  it('lets the majority win when one echo service sits behind another egress', async () => {
    const probe = await detectPublicIp(
      'A',
      stubFetch({ [V4[0]]: '203.0.113.7', [V4[1]]: '203.0.113.7', [V4[2]]: '198.51.100.9' }),
      V4,
    )
    expect(probe.ip).toBe('203.0.113.7')
    expect(probe.conflict).toBe(true)
    expect(probe.conflictDetail).toContain('v4b.example=203.0.113.7')
  })

  it('refuses to guess when a transparent proxy rotates the egress address', async () => {
    const probe = await detectPublicIp(
      'AAAA',
      stubFetch({
        [V6[0]]: '2409:8a62:2d4:5590::1',
        [V6[1]]: '2406:da14:14e9:5900::1',
        [V6[2]]: '2a01:4f8:1::1',
      }),
      V6,
    )
    expect(probe.ip).toBeNull()
    expect(probe.conflict).toBe(true)
    expect(probe.conflictDetail).toContain('v6a.example=2409:8a62:2d4:5590::1')
    expect(probe.conflictDetail).toContain('v6c.example=2a01:4f8:1::1')
  })

  it('ignores private / CGNAT answers and failed endpoints', async () => {
    const probe = await detectPublicIp(
      'A',
      stubFetch({ [V4[0]]: null, [V4[1]]: '192.168.2.226', [V4[2]]: '100.64.1.2' }),
      V4,
    )
    expect(probe.ip).toBeNull()
    expect(probe.conflict).toBe(false)
    expect(probe.results.map((r) => r.ip)).toEqual([null, null, null])
  })

  it('normalises IPv6 casing so the same address is not counted as a conflict', async () => {
    const probe = await detectPublicIp(
      'AAAA',
      stubFetch(Object.fromEntries(V6.map((u) => [u, '2409:8A62:2d4:5590::7']))),
      V6,
    )
    expect(probe.ip).toBe('2409:8a62:2d4:5590::7')
    expect(probe.conflict).toBe(false)
  })
})

describe('ip endpoint configuration', () => {
  it('defaults to three echo services per family', () => {
    const cfg = loadConfig({})
    expect(cfg.publicIpEndpointsV4).toEqual([
      'https://4.ipw.cn',
      'https://api4.ipify.org',
      'https://ipv4.icanhazip.com',
    ])
    expect(cfg.publicIpEndpointsV6).toHaveLength(3)
  })

  it('accepts DDNS_IP_ENDPOINTS_V4 / _V6 overrides so the router proxy can be bypassed', () => {
    const cfg = loadConfig({
      DDNS_IP_ENDPOINTS_V4: 'https://ip.internal.example/ip, https://other.example/',
      DDNS_IP_ENDPOINTS_V6: 'ftp://bad.example, not-a-url',
    })
    expect(cfg.publicIpEndpointsV4).toEqual([
      'https://ip.internal.example/ip',
      'https://other.example/',
    ])
    // invalid entries fall back to the defaults instead of breaking detection
    expect(cfg.publicIpEndpointsV6).toHaveLength(3)
  })
})