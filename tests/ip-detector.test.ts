import { describe, expect, it } from 'vitest'
import { pickInterfaceAddress } from '@/server/services/ip-detector'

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
    expect(pickInterfaceAddress(['2001:db8::2', '2001:db8:0:1::3'], '2001:db8:0:1::9', 'AAAA')).toBe(
      '2001:db8:0:1::3',
    )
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