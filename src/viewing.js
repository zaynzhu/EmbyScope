import { workComponents } from './identity.js'
import { RemoteError } from './emby.js'

const numericId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
const validId = (provider, value) => provider === 'imdb' ? /^tt\d+$/.test(value || '') : numericId(value)
const timestamp = item => item.pausedAt || item.watchedAt || ''

export function librarySnapshot(service) {
  const rows = service.selected('all')
  const catalogs = new Map(rows.map(row => [row.id, service.store.cache(row.id, 'catalog')]))
  const servers = rows.map(row => service.publicServer(row, catalogs.get(row.id)))
  return {
    items: service.collect(rows, 'catalog', catalogs).filter(item => ['Movie', 'Series'].includes(item.type)),
    servers, catalogs,
    complete: servers.length > 0 && servers.every(row => {
      const cache = row.datasets.catalog
      return cache.available && !cache.error && !cache.warning && !cache.stale
    })
  }
}

// 每次读取的快照独立建索引。查询作品可以关联多个组件，但不能改变下一条查询的关联范围。
function relatedItems(work, snapshot) {
  const ids = Object.entries(work.providerIds)
  if (!ids.length) return []
  if (!snapshot.byProvider) {
    snapshot.byProvider = new Map()
    for (const group of workComponents(snapshot.items)) {
      for (const item of group) for (const [provider, id] of Object.entries(item.providerIds)) {
        snapshot.byProvider.set(`${item.type}:${provider}:${id}`, group)
      }
    }
  }
  const groups = new Set(ids.map(([provider, id]) => snapshot.byProvider.get(`${work.type}:${provider}:${id}`)).filter(Boolean))
  if (groups.size <= 1) return [...groups][0] || []
  const matches = new Set([...groups].flat())
  return snapshot.items.filter(item => matches.has(item))
}

// 共享编号形成的整个组件都必须无冲突；不按名称猜测，也不跨电影／整剧层级关联。
export function matchLibrary(work, snapshot) {
  const marker = { ...work, providerIds: work.providerIds || {} }
  const group = relatedItems(marker, snapshot)
  const ids = new Map()
  for (const item of [...group, marker]) for (const [provider, value] of Object.entries(item.providerIds)) {
    if (!ids.has(provider)) ids.set(provider, new Set())
    ids.get(provider).add(value)
  }
  const conflict = work.identityConflict || [...ids.values()].some(values => values.size > 1)
  const sources = group.map(item => ({
    item, cache: snapshot.servers.find(row => row.id === item.serverId).datasets.catalog
  }))
  return {
    state: conflict ? 'conflict' : sources.length ? 'matched' : !Object.keys(marker.providerIds).length || !snapshot.complete ? 'unknown' : 'notFound',
    sources: conflict ? [] : sources, complete: snapshot.complete,
    message: conflict ? '作品编号存在冲突，请先核对元数据，未自动关联资源。'
      : sources.length ? '按作品编号关联；收录与更新时间以各服务器缓存为准。'
        : !Object.keys(marker.providerIds).length ? '尚无可关联的作品编号，不能根据同名判断收录。'
          : snapshot.complete ? '当前完整片库缓存中未找到同编号作品。' : '片库缓存缺失、过期或读取失败，暂不能确认是否收录。'
  }
}

export class ViewingService {
  constructor(service, trakt) {
    this.service = service
    this.trakt = trakt
    this.store = service.store
  }
  snapshot() {
    return { ...librarySnapshot(this.service), works: this.works() }
  }
  works() {
    const records = this.store.db.prepare('SELECT kind,data,updatedAt FROM trakt_cache').all()
      .flatMap(row => JSON.parse(row.data).map(item => ({ ...item, collection: row.kind, snapshotAt: row.updatedAt })))
    const details = new Map(this.store.db.prepare('SELECT key,data FROM trakt_details').all().map(row => [row.key, JSON.parse(row.data)]))
    const titles = new Map(this.store.db.prepare('SELECT key,localizedTitle FROM trakt_metadata').all().map(row => [row.key, row.localizedTitle]))
    const groups = new Map()
    for (const record of records) {
      const kind = record.type === 'movie' ? 'movies' : 'shows'
      const mediaId = kind === 'movies' ? record.traktId : record.showId
      if (!numericId(mediaId)) continue
      const key = `${kind}/${mediaId}`
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(record)
    }
    return [...groups].map(([key, entries]) => {
      entries.sort((a, b) => timestamp(b).localeCompare(timestamp(a)) || a.id.localeCompare(b.id))
      const [kind, mediaId] = key.split('/')
      const first = entries[0]
      const metadata = details.get(key)
      const providerIds = {}
      let identityConflict = false
      for (const provider of ['tmdb', 'imdb', 'tvdb']) {
        const field = kind === 'movies' ? `${provider}Id` : `show${provider[0].toUpperCase()}${provider.slice(1)}Id`
        const values = new Set(entries.map(item => item[field]).filter(value => validId(provider, value)))
        if (provider === 'tmdb' && numericId(metadata?.tmdbId)) values.add(metadata.tmdbId)
        if (values.size > 1) identityConflict = true
        if (values.size === 1) providerIds[provider] = [...values][0]
      }
      return {
        key, kind, mediaId, type: kind === 'movies' ? 'Movie' : 'Series',
        title: titles.get(key) || first.showTitle || first.title,
        originalTitle: first.showTitle || first.title, year: first.year || metadata?.year || null,
        providerIds, identityConflict, posterPath: `api/trakt/posters/${key}`,
        overview: metadata?.overview || null, genres: metadata?.genres || [],
        metadataAt: metadata?.checkedAt || null, records: entries
      }
    })
  }
  work(key) {
    const work = this.works().find(item => item.key === key)
    if (!work) throw new RemoteError('这部作品已不在当前 Trakt 快照中，请刷新列表', 404)
    return work
  }
  detail(key, params = new URLSearchParams()) {
    const { records, ...work } = this.work(key)
    const collection = params.get('collection') || 'recent'
    if (!['recent', 'watched', 'playback'].includes(collection)) throw new RemoteError('观看记录范围无效', 400)
    const filtered = this.trakt.posters.localized(records.filter(item => item.collection === collection))
    const pages = Math.max(1, Math.ceil(filtered.length / 24))
    const page = Math.min(pages, Math.max(1, Number.parseInt(params.get('page')) || 1))
    return {
      work, library: matchLibrary(work, librarySnapshot(this.service)), collection,
      records: filtered.slice((page - 1) * 24, page * 24), total: filtered.length, page, pages,
      counts: Object.fromEntries(['recent', 'watched', 'playback'].map(kind => [kind, records.filter(item => item.collection === kind).length])),
      updatedAt: records[0]?.snapshotAt || null
    }
  }
}
