import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { RemoteError } from './emby.js'
import { matchLibrary } from './viewing.js'

const text = (value, max) => typeof value === 'string' && value.length <= max

export class WatchlistService {
  constructor(viewing) {
    this.viewing = viewing
    this.store = viewing.store
    this.store.db.exec('CREATE TABLE IF NOT EXISTS viewing_watchlist (id TEXT PRIMARY KEY, sourceKey TEXT UNIQUE NOT NULL, data TEXT NOT NULL, note TEXT NOT NULL, pinned INTEGER NOT NULL, createdAt TEXT NOT NULL)')
    this.store.db.exec('CREATE TABLE IF NOT EXISTS viewing_links (key TEXT PRIMARY KEY, data TEXT NOT NULL)')
  }
  // 豆瓣关联跟随条目，手动关联跟随待看记录。原始片名、类型和备注始终独立保留。
  link(kind, id, method = 'GET', target) {
    const row = kind === 'douban'
      ? this.store.db.prepare('SELECT data FROM douban_items WHERE id=?').get(id)
      : this.store.db.prepare("SELECT data FROM viewing_watchlist WHERE id=? AND json_extract(data,'$.origin.kind')='manual'").get(id)
    if (!row) throw new RemoteError('原记录已不存在，请刷新后重试', 404)
    const key = `${kind}:${id}`
    if (method === 'GET') {
      const saved = this.store.db.prepare('SELECT data FROM viewing_links WHERE key=?').get(key)
      return { link: saved ? JSON.parse(saved.data) : null }
    }
    if (method === 'DELETE') {
      this.store.db.prepare('DELETE FROM viewing_links WHERE key=?').run(key)
      return { ok: true }
    }
    const origin = JSON.parse(row.data)
    const snapshot = this.viewing.snapshot()
    const candidate = target.kind === 'library' ? snapshot.items.find(item => item.key === target.key)
      : target.kind === 'trakt' ? snapshot.works.find(work => work.key === target.key) : null
    if (!candidate || candidate.type !== target.type || (origin.type !== 'Unknown' && origin.type !== candidate.type) ||
        (target.kind === 'library' && this.store.server(candidate.serverId)?.revision !== target.revision) ||
        !Object.keys(candidate.providerIds).length || !isDeepStrictEqual(candidate.providerIds, target.providerIds)) {
      throw new RemoteError('作品类型或编号不符，或搜索结果已更新，请重新选择', 409)
    }
    if (matchLibrary(candidate, snapshot).state === 'conflict') throw new RemoteError('作品编号存在冲突，请核对后再关联', 409)
    const { title, type, year, providerIds } = candidate
    const link = { title, type, year, providerIds }
    this.store.db.prepare('INSERT OR REPLACE INTO viewing_links VALUES(?,?)').run(key, JSON.stringify(link))
    return { ok: true }
  }
  resolve(body) {
    const origin = body.origin
    if (!origin || typeof origin !== 'object') throw new RemoteError('请选择作品来源', 400)
    if (origin.kind === 'trakt' && text(origin.key, 100)) {
      const { records, ...work } = this.viewing.work(origin.key)
      return { sourceKey: `trakt:${work.key}`, data: { ...work, origin: { kind: 'trakt', key: work.key } } }
    }
    if (origin.kind === 'library' && text(origin.serverId, 200) && text(origin.itemId, 200)) {
      const item = this.viewing.service.findItem(origin.serverId, origin.itemId)
      if (!['Movie', 'Series'].includes(item.type)) throw new RemoteError('请从电影或整部剧加入片单', 400)
      const revision = this.store.server(item.serverId).revision
      return { sourceKey: JSON.stringify(['library', item.serverId, revision, item.id]), data: {
        title: item.title, originalTitle: item.title, type: item.type, year: item.year, providerIds: item.providerIds,
        origin: { kind: 'library', serverId: item.serverId, itemId: item.id, revision }
      } }
    }
    if (origin.kind === 'douban' && typeof origin.key === 'string' && /^\d{1,20}$/.test(origin.key)) {
      const row = this.store.db.prepare('SELECT data FROM douban_items WHERE id=?').get(origin.key)
      if (!row) throw new RemoteError('豆瓣记录已不存在', 404)
      const item = JSON.parse(row.data)
      return { sourceKey: `douban:${item.id}`, data: { title: item.title, originalTitle: item.altTitle || item.title, type: item.type, providerIds: {}, origin: { kind: 'douban', key: item.id } } }
    }
    if (origin.kind === 'manual') {
      if (!text(body.title, 500) || !body.title.trim() || !['Movie', 'Series'].includes(body.type)) throw new RemoteError('请填写片名并选择电影或剧集', 400)
      const title = body.title.trim()
      return { sourceKey: JSON.stringify(['manual', body.type, title.normalize('NFKC').toLocaleLowerCase()]), data: { title, originalTitle: title, type: body.type, providerIds: {}, origin: { kind: 'manual' } } }
    }
    throw new RemoteError('作品来源无效', 400)
  }
  add(body) {
    const { sourceKey, data } = this.resolve(body)
    const existing = this.store.db.prepare('SELECT id FROM viewing_watchlist WHERE sourceKey=?').get(sourceKey)
    if (existing) return { id: existing.id, created: false }
    const id = randomUUID()
    this.store.db.prepare('INSERT INTO viewing_watchlist VALUES(?,?,?,?,?,?)').run(id, sourceKey, JSON.stringify(data), '', 0, new Date().toISOString())
    return { id, created: true }
  }
  update(id, body) {
    if (!text(body.note, 4000) || typeof body.pinned !== 'boolean') throw new RemoteError('备注最多 4000 字，置顶状态必须有效', 400)
    if (!this.store.db.prepare('UPDATE viewing_watchlist SET note=?,pinned=? WHERE id=?').run(body.note, Number(body.pinned), id).changes) throw new RemoteError('片单条目已不存在', 404)
    return { ok: true }
  }
  remove(id) {
    this.store.db.prepare('DELETE FROM viewing_watchlist WHERE id=?').run(id)
    this.store.db.prepare('DELETE FROM viewing_links WHERE key=?').run(`manual:${id}`)
    return { ok: true }
  }
  list(params, { all = false, project = value => value, snapshot = this.viewing.snapshot() } = {}) {
    const q = (params.get('q') || '').trim().toLocaleLowerCase().slice(0, 200)
    const rows = project(this.store.db.prepare(`SELECT w.*, l.data AS link FROM viewing_watchlist w
      LEFT JOIN viewing_links l ON l.key=CASE WHEN w.sourceKey LIKE 'douban:%' THEN w.sourceKey ELSE 'manual:' || w.id END
      ORDER BY pinned DESC,createdAt DESC,id`).all().map(row => {
      const work = JSON.parse(row.data)
      if (row.link) {
        const link = JSON.parse(row.link)
        Object.assign(work, { link, type: link.type, year: link.year, providerIds: link.providerIds })
      }
      return { id: row.id, work, note: row.note, pinned: !!row.pinned, createdAt: row.createdAt }
    })).filter(item => !q || `${item.work.title} ${item.work.originalTitle} ${item.work.link?.title || ''} ${item.note}`.toLocaleLowerCase().includes(q))
    const pageSize = all ? Math.max(1, rows.length) : 12
    const pages = Math.max(1, Math.ceil(rows.length / pageSize))
    const page = Math.min(pages, Math.max(1, Number.parseInt(params.get('page')) || 1))
    const traktWorks = new Set(snapshot.works.map(work => work.key))
    const items = rows.slice((page - 1) * pageSize, page * pageSize).map(item => {
      const origin = item.work.origin
      let available = false
      if (origin.kind === 'trakt') available = traktWorks.has(origin.key)
      if (origin.kind === 'douban') available = !!this.store.db.prepare('SELECT 1 FROM douban_items WHERE id=?').get(origin.key)
      if (origin.kind === 'library') {
        snapshot.byKey ??= new Map(snapshot.items.map(media => [media.key, media]))
        available = this.store.server(origin.serverId)?.revision === origin.revision && snapshot.byKey.has(`${origin.serverId}:${origin.itemId}`)
      }
      return { ...item, sourceAvailable: available, library: matchLibrary(item.work, snapshot) }
    })
    return { items, total: rows.length, page, pages }
  }
}
