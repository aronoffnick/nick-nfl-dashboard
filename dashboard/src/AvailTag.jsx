export default function AvailTag({ tag }) {
  if (tag !== 'OUT' && tag !== 'Q') return null
  return <i className={`avail-tag avail-${tag === 'OUT' ? 'out' : 'q'}`}>{tag}</i>
}
