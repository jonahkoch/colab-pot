import { describe, expect, it } from 'vitest'
import { appNetwork, expectedNetworkId, networkMismatch, shortAddress } from './network'

describe('appNetwork', () => {
  it('reads a known network', () => {
    expect(appNetwork('preprod')).toBe('preprod')
    expect(appNetwork(' Mainnet ')).toBe('mainnet')
  })
  it('defaults to preprod when blank or unknown', () => {
    expect(appNetwork(undefined)).toBe('preprod')
    expect(appNetwork('devnet')).toBe('preprod')
  })
})

describe('networkMismatch', () => {
  it('accepts a testnet wallet on preprod', () => {
    expect(expectedNetworkId('preprod')).toBe(0)
    expect(networkMismatch(0, 'preprod')).toBeNull()
  })
  it('rejects a mainnet wallet on preprod', () => {
    expect(networkMismatch(1, 'preprod')).toMatch(/mainnet.*preprod/)
  })
  it('rejects a testnet wallet on mainnet', () => {
    expect(networkMismatch(0, 'mainnet')).toMatch(/testnet.*mainnet/)
  })
})

describe('shortAddress', () => {
  it('keeps short strings and trims long ones', () => {
    expect(shortAddress('addr_test1abc')).toBe('addr_test1abc')
    expect(shortAddress('addr_test1' + 'x'.repeat(50) + 'k3xq99')).toBe('addr_test1xx…k3xq99')
  })
})
