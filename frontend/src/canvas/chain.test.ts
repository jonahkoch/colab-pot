import { describe, expect, it } from 'vitest'
import { DEFAULT_IMAGE_GATEWAY, imageUrl } from './chain'

const cid = 'QmZUQbe8vgrBcSrHpU33yiB54gpBLU6yq1JdqNCAqBmjzg'

describe('imageUrl', () => {
  it('uses the Pinata gateway when VITE_IPFS_GATEWAY is blank', () => {
    expect(imageUrl(cid, {} as ImportMetaEnv)).toBe(`${DEFAULT_IMAGE_GATEWAY}${cid}`)
    expect(imageUrl(cid, { VITE_IPFS_GATEWAY: '  ' } as ImportMetaEnv)).toBe(`${DEFAULT_IMAGE_GATEWAY}${cid}`)
  })

  it('uses VITE_IPFS_GATEWAY when set, with or without a trailing slash', () => {
    expect(imageUrl(cid, { VITE_IPFS_GATEWAY: 'https://x.mypinata.cloud/ipfs' } as ImportMetaEnv)).toBe(
      `https://x.mypinata.cloud/ipfs/${cid}`,
    )
  })
})
