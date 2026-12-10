import type { RemixNode } from 'colab-pot-off-chain'
import { shortAddress } from '../wallet/network'
import { imageUrl } from './chain'

type Props = {
  tree: RemixNode
  /** The image picked as the parent of a new Contribution, if any. */
  selected?: string | null
  onSelect?: (cid: string) => void
}

const label = (n: RemixNode) =>
  n.status === 'seed' ? 'Seed image' : n.status === 'claimed' ? `Claim ${(n.claimIndex ?? 0) + 1}` : 'Waiting for approval'

/** The remix tree: the seed image, each Contribution under the image it remixes. */
export function RemixTree({ tree, selected, onSelect }: Props) {
  return (
    <ul className="remix-tree" data-testid="remix-tree">
      <RemixBranch node={tree} selected={selected} onSelect={onSelect} />
    </ul>
  )
}

function RemixBranch({ node, selected, onSelect }: { node: RemixNode } & Omit<Props, 'tree'>) {
  const pickable = onSelect !== undefined
  return (
    <li>
      <button
        type="button"
        className={`remix-node remix-${node.status}${selected === node.cid ? ' is-selected' : ''}`}
        disabled={!pickable}
        onClick={() => onSelect?.(node.cid)}
        title={pickable ? 'Remix this image' : undefined}
      >
        <img src={imageUrl(node.cid)} alt={label(node)} loading="lazy" />
        <span className="remix-caption">
          {label(node)}
          {node.claimant && <span className="muted"> · {shortAddress(node.claimant, 10, 4)}</span>}
        </span>
      </button>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((c) => <RemixBranch key={c.cid} node={c} selected={selected} onSelect={onSelect} />)}
        </ul>
      )}
    </li>
  )
}
