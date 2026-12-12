import { RemoteError } from './emby.js'

const RETAINED = 10000
const PAGE_SIZE = 24
const index = items => new Map(items.map(item => [item.type + ':' + item.id, item]))

export class LibraryChanges {
  constructor(store) {
    this.db = store.db
    this.errors = new Set()
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS library_baselines (
        serverId TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS library_changes (
        id INTEGER PRIMARY KEY, serverId TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        observedAt TEXT NOT NULL, kind TEXT NOT NULL, itemId TEXT NOT NULL, type TEXT NOT NULL,
        title TEXT NOT NULL, previousTitle TEXT, year INTEGER
      );
      CREATE TRIGGER IF NOT EXISTS reset_library_changes AFTER UPDATE OF revision ON servers
      WHEN NEW.revision != OLD.revision BEGIN
        DELETE FROM library_baselines WHERE serverId=NEW.id;
        DELETE FROM library_changes WHERE serverId=NEW.id;
      END
    `)
  }
  // 片库写入后其余接口仍可能失败，单独保留最近一次完成校准的作品摘要。
  record(serverId, catalog) {
    try {
      const items = catalog.data.filter(item => item.type === 'Movie' || item.type === 'Series')
        .map(({ id, type, title, year }) => ({ id, type, title, year }))
      const previous = this.db.prepare('SELECT data FROM library_baselines WHERE serverId=?').get(serverId)
      const data = JSON.stringify(items)
      if (data !== previous?.data) {
        this.db.exec('BEGIN')
        try {
          if (previous) {
            const before = index(JSON.parse(previous.data))
            const after = index(items)
            const insert = this.db.prepare(`INSERT INTO library_changes(serverId,observedAt,kind,itemId,type,title,previousTitle,year)
              VALUES(?,?,?,?,?,?,?,?)`)
            const save = (kind, item, oldTitle = null) => insert.run(serverId, catalog.updatedAt, kind, item.id, item.type, item.title, oldTitle, item.year)
            for (const [key, item] of after) {
              const old = before.get(key)
              if (!old) save('added', item)
              else if (old.title !== item.title) save('renamed', item, old.title)
            }
            for (const [key, item] of before) if (!after.has(key)) save('removed', item)
            this.db.prepare('DELETE FROM library_changes WHERE id IN (SELECT id FROM library_changes ORDER BY id DESC LIMIT -1 OFFSET ?)').run(RETAINED)
          }
          this.db.prepare('INSERT OR REPLACE INTO library_baselines VALUES(?,?)').run(serverId, data)
          this.db.exec('COMMIT')
        } catch (error) {
          this.db.exec('ROLLBACK')
          throw error
        }
      }
      this.errors.delete(serverId)
    } catch {
      // 记录失败不影响片库同步，下次从上次成功的摘要开始比较。
      this.errors.add(serverId)
    }
  }
  list(params) {
    const server = params.get('server') || 'all'
    const kind = params.get('kind')
    const conditions = []
    const values = []
    if (server !== 'all') { conditions.push('c.serverId=?'); values.push(server) }
    if (kind) {
      if (!['added', 'removed', 'renamed'].includes(kind)) throw new RemoteError('变化类型无效', 400)
      conditions.push('c.kind=?')
      values.push(kind)
    }
    if (params.has('from') || params.has('until')) {
      const start = Date.parse(params.get('from'))
      const end = Date.parse(params.get('until'))
      if (!(end > start)) throw new RemoteError('请选择有效日期', 400)
      conditions.push('c.observedAt>=? AND c.observedAt<?')
      values.push(new Date(start).toISOString(), new Date(end).toISOString())
    }
    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''
    const { total } = this.db.prepare(`SELECT count(*) AS total FROM library_changes c ${where}`).get(...values)
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
    const page = Math.min(pages, Math.max(1, Number.parseInt(params.get('page')) || 1))
    const items = this.db.prepare(`SELECT c.*,s.name AS serverName FROM library_changes c JOIN servers s ON s.id=c.serverId
      ${where} ORDER BY c.id DESC LIMIT ? OFFSET ?`).all(...values, PAGE_SIZE, (page - 1) * PAGE_SIZE)
    const failed = server === 'all' ? this.errors.size : this.errors.has(server)
    return { items, total, page, pages, retained: RETAINED, error: failed ? '部分变化记录未能更新，请在下次完整校准后重试。' : null }
  }
}
