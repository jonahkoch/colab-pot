import { describe, expect, it } from 'vitest'
import { waitForTx } from './chain'

const noSleep = async () => {}

describe('waitForTx', () => {
  it('resolves true once the provider finds the transaction', async () => {
    let calls = 0
    const provider = {
      fetchTxInfo: async () => {
        calls += 1
        if (calls < 3) throw new Error('404 not found')
        return { hash: 'abc' } as never
      },
    }
    await expect(waitForTx(provider, 'abc', { sleep: noSleep })).resolves.toBe(true)
    expect(calls).toBe(3)
  })

  it('resolves false after the timeout instead of throwing', async () => {
    let calls = 0
    const provider = { fetchTxInfo: async () => { calls += 1; throw new Error('404') } }
    await expect(waitForTx(provider, 'abc', { pollMs: 10, timeoutMs: 50, sleep: noSleep })).resolves.toBe(false)
    expect(calls).toBe(6)
  })
})
