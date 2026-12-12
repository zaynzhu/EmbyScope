import { randomUUID } from 'node:crypto'
import { episodeEvidence } from './episode-audit.js'
import { RemoteError } from './emby.js'
import { librarySnapshot, matchLibrary } from './viewing.js'

// 调度每 30 秒检查一次，允许两次检查的启动偏差。分页用时不计入启动延迟。
const SCHEDULE_GRACE_MS = 60000

export class ArrivalService {
  constructor(viewing, tracking, watchlist) {
    this.viewing = viewing
    this.tracking = tracking
    this.watchlist = watchlist
    this.store = viewing.store
    this.completedSchedules = new Map()
    this.error = null
    this.store.db.exec(`CREATE TABLE IF NOT EXISTS viewing_arrival_baselines (key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS viewing_arrivals (id TEXT PRIMARY KEY, scope TEXT NOT NULL, data TEXT NOT NULL, createdAt TEXT NOT NULL, readAt TEXT)`)
  }
  observations(change) {
    const service = this.viewing.service
    const snapshot = this.viewing.snapshot()
    const rows = this.store.servers()
    const confirmed = (id, kind) => !service.jobs.get(id)?.full ||
      id === change?.serverId && (change.kind === 'catalog' || change.kind === kind)
    const topology = rows.map(row => [row.id, row.revision]).sort((a, b) => a[0].localeCompare(b[0]))
    const catalogEvidence = Object.fromEntries(rows.map(row => [`${row.id}:catalog`, snapshot.catalogs.get(row.id)?.updatedAt || null]))
    const validCatalog = serverId => {
      const cache = snapshot.servers.find(server => server.id === serverId)?.datasets.catalog
      return cache?.available && !cache.error && !cache.warning && !cache.stale
    }
    const periods = new Map(rows.map(row => [row.id, (row.fullHours || 24) * 3600000]))
    const catalogExpiry = (serverId, evidence = catalogEvidence) => Date.parse(evidence[`${serverId}:catalog`]) + periods.get(serverId)
    const allCatalogExpiry = Math.min(...rows.map(row => catalogExpiry(row.id)))
    // 校准可能交错完成。只记住本次运行中仍与现有快照对应的启动时间，不能用甲服的准点替乙服续期。
    const schedules = new Map()
    for (const { id } of rows) {
      const updatedAt = catalogEvidence[`${id}:catalog`]
      const completed = this.completedSchedules.get(id)
      const job = service.jobs.get(id)
      if (change?.kind === 'catalog' && change.serverId === id && validCatalog(id) && job?.scheduledAt != null) {
        schedules.set(id, { updatedAt, scheduledAt: job.scheduledAt })
      } else if (completed?.updatedAt === updatedAt) schedules.set(id, completed)
    }
    this.completedSchedules = schedules
    const onSchedule = (before, now) => {
      let earliest = Infinity
      for (const { id } of rows) {
        const deadline = catalogExpiry(id, before.evidence)
        earliest = Math.min(earliest, deadline)
        if (deadline > now) continue
        const job = service.jobs.get(id)
        const completed = schedules.get(id)
        const started = job?.scheduledAt ?? job?.next?.scheduledAt ??
          (completed && completed.updatedAt !== before.evidence[`${id}:catalog`] ? completed.scheduledAt : now)
        if (started > deadline + SCHEDULE_GRACE_MS) return false
      }
      // 单剧证据、季集资料等更早过期时，不能用片库校准延长它们的期限。
      return earliest === before.validUntil
    }
    const observation = (key, scope, work, state, sources, expiry, evidence, proof, destination) => ({
      key, scope, work, state, sources, validUntil: expiry, evidence, proof, destination,
      fingerprint: JSON.stringify([topology, work.type, Object.entries(work.providerIds || {}).sort()])
    })
    const entries = []
    for (const entry of this.watchlist.list(new URLSearchParams(), { all: true, snapshot }).items) {
      if (entry.work.type !== 'Movie') continue
      const sources = entry.library.sources.filter(source => validCatalog(source.item.serverId))
      const state = sources.length ? 'available' : entry.library.state === 'notFound' ? 'missing' : 'unknown'
      const proof = sources.map(source => `${source.item.serverId}:catalog`)
      const expiry = sources.length ? Math.min(...sources.map(source => catalogExpiry(source.item.serverId))) : allCatalogExpiry
      const names = sources.filter(source => confirmed(source.item.serverId)).map(source => source.item.serverName)
      entries.push(observation(`watchlist:${entry.id}`, '', entry.work, state, names, expiry, catalogEvidence, proof, { kind: 'watchlist' }))
    }
    const account = this.tracking.account()
    for (const entry of this.tracking.list(new URLSearchParams(), { all: true, snapshot }).items) {
      if (!account || entry.target?.mode !== 'next') continue
      const evidence = { ...catalogEvidence }
      const proof = []
      const expiries = []
      const availableExpiries = []
      const sources = []
      for (const source of entry.sources) {
        const facts = episodeEvidence(service, source.item, snapshot)
        const key = `${source.item.serverId}:${facts.kind}`
        evidence[key] = facts.updatedAt
        expiries.push(facts.expiresAt, catalogExpiry(source.item.serverId))
        if (source.state === 'available' && validCatalog(source.item.serverId)) {
          availableExpiries.push(Math.min(facts.expiresAt, catalogExpiry(source.item.serverId)))
          if (confirmed(source.item.serverId, facts.kind)) sources.push(source.item.serverName)
          proof.push(key, `${source.item.serverId}:catalog`)
        }
      }
      const state = proof.length ? 'available' : entry.state === 'notFound' && snapshot.complete ? 'missing' : 'unknown'
      const expiry = Math.min(Date.parse(entry.work.metadataAt) + 86400000,
        proof.length ? Math.max(...availableExpiries) : Math.min(...expiries, allCatalogExpiry))
      const target = entry.target
      entries.push(observation(`tracking:${account}:${entry.work.key}:${target.season}:${target.episode}`, account, entry.work, state, sources, expiry, evidence, proof,
        { kind: 'tracking', key: entry.work.key, season: target.season, episode: target.episode }))
    }
    const waitingForCatalog = !snapshot.complete && snapshot.servers.every(server => {
      const cache = server.datasets.catalog
      return cache.available && !cache.warning && !cache.error && ['online', 'partial'].includes(server.status)
    })
    return { entries, waitingForCatalog, onSchedule }
  }
  observe(change = null) {
    // 只有成功保存片库／单集快照的回调允许生成提示。
    try {
      const now = Date.now()
      const { entries, waitingForCatalog, onSchedule } = this.observations(change)
      const jobs = this.viewing.service.jobs
      const scheduledAt = change?.kind === 'catalog' ? jobs.get(change.serverId)?.scheduledAt : null
      const active = new Set(entries.map(item => item.key))
      const previous = new Map(this.store.db.prepare('SELECT key,data FROM viewing_arrival_baselines').all().map(row => [row.key, row.data]))
      this.store.db.exec('BEGIN')
      try {
        for (const key of previous.keys()) if (!active.has(key)) this.store.db.prepare('DELETE FROM viewing_arrival_baselines WHERE key=?').run(key)
        for (const item of entries) {
          const data = JSON.stringify(item)
          if (data === previous.get(item.key)) continue
          const before = previous.has(item.key) ? JSON.parse(previous.get(item.key)) : null
          const wasMissing = before?.state === 'missing' && before.fingerprint === item.fingerprint
          // 其他来源更新时，过期只代表等待新快照。失败、换连接和长时间断档仍重建基线。
          if (wasMissing && item.state === 'unknown' && waitingForCatalog && before.validUntil <= now && onSchedule(before, now)) continue
          // 其他服务器的成功回调也能看到提前写入的片库。等提供证据的来源完成后再推进基线。
          if (wasMissing && item.state === 'available' && !item.sources.length) continue
          const changedKey = change && `${change.serverId}:${change.kind}`
          const changedProof = changedKey && item.proof.includes(changedKey) && Date.parse(item.evidence[changedKey]) > (Date.parse(before?.evidence?.[changedKey]) || 0)
          const validBaseline = wasMissing && (before.validUntil > now || scheduledAt != null && onSchedule(before, now))
          if (validBaseline && item.state === 'available' && item.validUntil > now && changedProof) {
            const notice = { work: item.work, sources: item.sources, destination: item.destination }
            this.store.db.prepare('INSERT INTO viewing_arrivals VALUES(?,?,?,?,NULL)').run(randomUUID(), item.scope, JSON.stringify(notice), new Date(now).toISOString())
          }
          this.store.db.prepare('INSERT OR REPLACE INTO viewing_arrival_baselines VALUES(?,?)').run(item.key, data)
        }
        this.store.db.exec('COMMIT')
      } catch (error) { this.store.db.exec('ROLLBACK'); throw error }
      this.error = null
    } catch {
      // 提示保存失败不回滚已成功读取的片库，不把内部异常或凭据回传给界面。
      this.error = '入库提示未能更新，请刷新本地状态后重试。'
    }
  }
  list(params) {
    const account = this.tracking.account() || ''
    const { total, unread } = this.store.db.prepare("SELECT count(*) AS total, count(*) FILTER (WHERE readAt IS NULL) AS unread FROM viewing_arrivals WHERE scope='' OR scope=?").get(account)
    const pages = Math.max(1, Math.ceil(total / 24))
    const page = Math.min(pages, Math.max(1, Number.parseInt(params.get('page')) || 1))
    const rows = this.store.db.prepare("SELECT * FROM viewing_arrivals WHERE scope='' OR scope=? ORDER BY createdAt DESC,id DESC LIMIT 24 OFFSET ?").all(account, (page - 1) * 24)
    return { items: rows.map(row => ({ id: row.id, ...JSON.parse(row.data), createdAt: row.createdAt, readAt: row.readAt })),
      total, unread, page, pages, error: this.error }
  }
  target(id) {
    const row = this.store.db.prepare("SELECT data FROM viewing_arrivals WHERE id=? AND (scope='' OR scope=?)").get(id, this.tracking.account() || '')
    if (!row) throw new RemoteError('提示已不存在或属于其他账号', 404)
    const { destination, work, sources } = JSON.parse(row.data)
    if (destination.kind === 'tracking') {
      const current = this.viewing.work(destination.key)
      if (current.identityConflict || current.type !== 'Series') throw new RemoteError('剧集编号有冲突，请在追剧中核对', 409)
      return { key: current.key }
    }
    // 以提示生成时的作品编号重新定位，兼容旧提示及服务器重建后变化的条目编号。
    const match = matchLibrary(work, librarySnapshot(this.viewing.service))
    const fresh = match.sources.filter(({ cache }) => cache.available && !cache.error && !cache.warning && !cache.stale)
    const source = fresh.find(({ item }) => sources.includes(item.serverName)) || fresh[0]
    if (!source) throw new RemoteError('当前片库无法确认这部电影的资源，请更新片库或查看待看片单', 404)
    return { item: source.item }
  }
  markRead(id) {
    if (!this.store.db.prepare("UPDATE viewing_arrivals SET readAt=COALESCE(readAt,?) WHERE id=? AND (scope='' OR scope=?)").run(new Date().toISOString(), id, this.tracking.account() || '').changes) throw new RemoteError('提示已不存在或属于其他账号', 404)
    return { ok: true }
  }
}
