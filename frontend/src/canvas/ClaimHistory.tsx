import { type ClaimRecord, formatPercent, totalShares } from 'colab-pot-off-chain'
import { shortAddress } from '../wallet/network'
import { imageUrl } from './chain'

type Props = {
  history: ClaimRecord[]
  /** The Canvas's Contributor cap (total Shares = 2^cap), or null once it is sold. */
  cap: number | null
}

/** Every Claim made on a Canvas, read from chain data only (see getClaimHistory). */
export function ClaimHistory({ history, cap }: Props) {
  if (history.length === 0)
    return <p className="muted" data-testid="claim-history">No Claims yet: the Creator's Shares are the only ones out.</p>
  const whole = cap === null ? null : totalShares(cap)
  return (
    <table className="claim-history" data-testid="claim-history">
      <thead>
        <tr>
          <th scope="col">Claim</th>
          <th scope="col">Contributor</th>
          <th scope="col">Shares</th>
          <th scope="col">Contribution</th>
          <th scope="col">Approved by</th>
          <th scope="col">Tx</th>
        </tr>
      </thead>
      <tbody>
        {history.map((h) => (
          <tr key={h.txHash}>
            <td>{h.claimIndex + 1}</td>
            <td title={h.claimant}>{shortAddress(h.claimant, 10, 4)}</td>
            <td>
              {h.shares.toLocaleString('en-US')}
              {whole !== null && <span className="muted"> ({formatPercent(h.shares, whole)})</span>}
            </td>
            <td className="history-images">
              <img src={imageUrl(h.contribution)} alt={`Contribution of Claim ${h.claimIndex + 1}`} loading="lazy" />
              <span className="muted">remix of</span>
              <img src={imageUrl(h.parent)} alt="Parent image" loading="lazy" />
            </td>
            <td title={h.approver}>Creator {shortAddress(h.approver, 6, 4)}</td>
            <td title={h.txHash}><code>{h.txHash.slice(0, 8)}</code></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
