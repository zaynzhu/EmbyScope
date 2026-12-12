import { homeSnapshot } from './home.js'

export function todaySnapshot(viewing, tracking, watchlist, snapshot = viewing.snapshot()) {
  const tracked = tracking.list(new URLSearchParams(), { all: true, snapshot }).items
  const saved = watchlist.list(new URLSearchParams(), { all: true, snapshot }).items
  const next = tracked.filter(entry => entry.target?.mode === 'next' && entry.state === 'available')
  // 关联到资源不等于证据仍有效；首页只推荐有新鲜、成功片库快照的来源。
  const available = saved.map(entry => ({ ...entry, library: { ...entry.library, sources: entry.library.sources.filter(source =>
    source.cache.available && !source.cache.stale && !source.cache.error && !source.cache.warning
  ) } })).filter(entry => entry.library.state === 'matched' && entry.library.sources.length > 0)
  const home = viewing.trakt.home()
  const resume = home.status.connected || home.status.updatedAt ? [] : homeSnapshot(viewing.store, viewing.service.selected('all'), Date.now(), snapshot.catalogs).resume.slice(0, 8)
  return {
    playback: home.playback, resume, next: next.slice(0, 6), watchlist: available.slice(0, 6),
    nextTotal: next.length, watchlistTotal: available.length, trackedTotal: tracked.length, savedTotal: saved.length,
    updatedAt: home.status.updatedAt || null
  }
}
