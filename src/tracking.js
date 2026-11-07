import { RemoteError } from './emby.js'
import { episodeEvidence } from './episode-audit.js'
import { librarySnapshot, matchLibrary } from './viewing.js'

const validPosition = item => Number.isInteger(item?.season) && item.season > 0 && Number.isInteger(item?.episode) && item.episode > 0

export function nextEpisode(watched, playback, seasons) {
  if (validPosition(playback) && (!watched || (playback.pausedAt || '') > (watched.watchedAt || ''))) {
    return { season: playback.season, episode: playback.episode, mode: 'resume' }
  }
  if (!validPosition(watched)) return null
  const season = seasons.find(value => value.number === watched.season)
  if (!season || watched.episode > season.episodes) return null
  if (watched.episode < season.episodes) return { season: watched.season, episode: watched.episode + 1, mode: 'next' }
  const next = seasons.find(value => value.number === watched.season + 1 && value.episodes > 0)
  return next ? { season: next.number, episode: 1, mode: 'next' } : null
}

export class TrackingService {
  constructor(viewing) {
    this.viewing = viewing
    this.store = viewing.store
    this.store.db.exec('CREATE TABLE IF NOT EXISTS viewing_tracking (account TEXT NOT NULL, key TEXT NOT NULL, following INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(account,key))')
  }
  account() {
    const credentials = this.viewing.trakt.credentials()
    return credentials.accountId || credentials.account || null
  }
  rows() {
    return this.store.db.prepare('SELECT key,following,data FROM viewing_tracking WHERE account=?').all(this.account() || '')
  }
  state(key, work = this.viewing.work(key)) {
    const saved = this.rows().find(row => row.key === key)
    const automatic = work.records.some(item => item.collection === 'playback')
    return { following: saved ? !!saved.following : automatic, automatic: !saved && automatic, supported: work.type === 'Series' && !!this.account() }
  }
  configure({ key, following }) {
    if (typeof key !== 'string' || typeof following !== 'boolean') throw new RemoteError('请选择有效作品与追剧状态', 400)
    const account = this.account()
    if (!account) throw new RemoteError('请先连接 Trakt 账号', 409)
    let work = this.viewing.works().find(item => item.key === key)
    if (!work && !following) {
      const row = this.rows().find(item => item.key === key)
      if (row) work = { ...JSON.parse(row.data), records: [] }
    }
    if (!work || work.type !== 'Series') throw new RemoteError('当前作品不能加入追剧', 400)
    const { records, ...snapshot } = work
    this.store.db.prepare('INSERT OR REPLACE INTO viewing_tracking VALUES(?,?,?,?)').run(account, key, Number(following), JSON.stringify(snapshot))
    return this.state(key, work)
  }
  list(params, { all = false } = {}) {
    const works = this.viewing.works().filter(work => work.type === 'Series')
    const saved = new Map(this.rows().map(row => [row.key, row]))
    const selected = works.filter(work => saved.has(work.key) ? saved.get(work.key).following : work.records.some(item => item.collection === 'playback'))
    for (const row of saved.values()) if (row.following && !works.some(work => work.key === row.key)) selected.push({ ...JSON.parse(row.data), records: [], unavailable: true })
    const q = (params.get('q') || '').trim().toLocaleLowerCase().slice(0, 200)
    const filtered = selected.filter(work => !q || `${work.title} ${work.originalTitle}`.toLocaleLowerCase().includes(q))
      .sort((a, b) => (b.records[0]?.pausedAt || b.records[0]?.watchedAt || '').localeCompare(a.records[0]?.pausedAt || a.records[0]?.watchedAt || '') || a.key.localeCompare(b.key))
    const total = filtered.length
    const pageSize = all ? Math.max(1, total) : 12
    const pages = Math.max(1, Math.ceil(total / pageSize))
    const page = Math.min(pages, Math.max(1, Number.parseInt(params.get('page')) || 1))
    const snapshot = librarySnapshot(this.viewing.service)
    const items = filtered.slice((page - 1) * pageSize, page * pageSize).map(({ records, ...work }) => {
      const watched = records.filter(item => item.collection !== 'playback').sort((a, b) => (b.watchedAt || '').localeCompare(a.watchedAt || ''))[0] || null
      const playback = records.filter(item => item.collection === 'playback').sort((a, b) => (b.pausedAt || '').localeCompare(a.pausedAt || ''))[0] || null
      const detail = this.store.db.prepare('SELECT data FROM trakt_details WHERE key=?').get(work.key)
      const metadata = detail ? JSON.parse(detail.data) : null
      const metadataFresh = metadata?.checkedAt && Date.now() - Date.parse(metadata.checkedAt) < 86400000
      const target = nextEpisode(watched, playback, metadataFresh ? metadata.seasons || [] : [])
      const library = matchLibrary(work, snapshot)
      const sources = library.sources.map(source => {
        const evidence = episodeEvidence(this.viewing.service, source.item)
        const season = evidence.seasons.find(season => season.number === target?.season)
        const present = !!target && evidence.eligible && !!season?.present.some(range => range.start <= target.episode && range.end >= target.episode)
        return { item: source.item, updatedAt: evidence.updatedAt, reasons: evidence.reasons, running: evidence.running,
          state: !target || !evidence.eligible ? 'unknown' : present ? 'available' : 'notFound' }
      })
      const state = !target || library.state === 'conflict' ? 'unknown' : sources.some(source => source.state === 'available') ? 'available'
        : library.state === 'notFound' || sources.length && sources.every(source => source.state === 'notFound') ? 'notFound' : 'unknown'
      return {
        work, watched, playback, target, sources, state,
        message: !target ? '下一集尚不能确认；可打开作品详情读取季集资料。没有下一集证据不代表全剧看完。'
          : state === 'available' ? '当前单集缓存包含该编号；不代表已验证视频可播放。'
            : state === 'notFound' ? '当前有效缓存中未找到该集；不代表尚未播出。' : library.state === 'conflict' ? library.message : '单集证据不足，请按需读取对应剧集。',
        updatedAt: records[0]?.snapshotAt || null
      }
    })
    return { items, total, page, pages, connected: !!this.account(), running: items.some(item => item.sources.some(source => source.running)) }
  }
}
