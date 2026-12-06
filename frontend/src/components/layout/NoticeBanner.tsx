import type { Notice } from '../../types'

export function NoticeBanner({ notice }: { notice: Notice }) {
  if (!notice) return null
  return <div className={`notice ${notice.kind}`} role="status">{notice.text}</div>
}
