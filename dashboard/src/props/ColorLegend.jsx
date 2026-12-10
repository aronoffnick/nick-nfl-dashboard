import './colorLegend.css'

export default function ColorLegend() {
  return <p className="color-legend">
    <span><i className="is-support" aria-hidden="true" />Green supports the bet as written</span>
    <span><i className="is-against" aria-hidden="true" />Amber works against it</span>
    <span><i className="is-neutral" aria-hidden="true" />Grey is neutral</span>
  </p>
}
