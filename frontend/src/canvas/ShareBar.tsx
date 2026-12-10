import type { ShareBarView } from './view'

/** Share bar: claimed / next Claim / unclaimed tail, as percentages. */
export function ShareBar({ bar }: { bar: ShareBarView }) {
  return (
    <div className="share-bar-wrap">
      <div className="share-bar" role="img" aria-label={`${bar.claimedLabel} claimed`}>
        <span className="share-claimed" style={{ width: `${bar.claimed}%` }} />
        <span className="share-next" style={{ width: `${bar.next}%` }} />
        <span className="share-unclaimed" style={{ width: `${bar.unclaimed}%` }} />
      </div>
      <div className="share-legend">
        <span><i className="dot dot-claimed" />{bar.claimedLabel} claimed</span>
        {bar.nextLabel && <span><i className="dot dot-next" />next Claim {bar.nextLabel}</span>}
      </div>
    </div>
  )
}
