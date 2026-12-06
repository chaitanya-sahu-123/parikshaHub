export function DetailRow({ label, value }: { label: string; value: string }) {
  return <div className="detail-row"><dt>{label}</dt><dd>{value || 'Not available'}</dd></div>
}
