import { RemoteError } from './emby.js'

export class DoubanCollections {
  constructor(store) { this.db = store.db }

  list() {
    const items = this.db.prepare('SELECT data FROM douban_items WHERE id=?')
    return this.db.prepare('SELECT * FROM douban_collections ORDER BY rowid DESC').all().map(row => ({
      id: row.id, title: row.title, revision: row.revision,
      items: JSON.parse(row.itemIds).map(id => items.get(id)).filter(Boolean).map(item => JSON.parse(item.data))
    }))
  }

  save(id, { title, itemIds, revision }) {
    title = typeof title === 'string' ? title.trim() : ''
    if (!title || [...title].length > 80) throw new RemoteError('片单名称须为 1 至 80 个字符', 400)
    if (!Array.isArray(itemIds) || itemIds.length > 100 || itemIds.some(id => typeof id !== 'string' || !/^\d{1,20}$/.test(id))) {
      throw new RemoteError('请选择有效的豆瓣作品，每份片单最多 100 部', 400)
    }
    if (new Set(itemIds).size !== itemIds.length) throw new RemoteError('同一部作品只能加入一次', 400)
    if (!Number.isSafeInteger(revision) || revision < 0) throw new RemoteError('片单版本无效', 400)

    const findItem = this.db.prepare('SELECT data FROM douban_items WHERE id=?')
    const items = itemIds.map(id => {
      const item = findItem.get(id)
      if (!item) throw new RemoteError('有作品已不在本机豆瓣记录中，请移除后重试', 409)
      return JSON.parse(item.data)
    })
    const order = JSON.stringify(itemIds)
    const current = this.db.prepare('SELECT * FROM douban_collections WHERE id=?').get(id)
    // 同一个草稿重试时可取回已保存结果；版本校验防止覆盖后来编辑的片单。
    if (current?.title === title && current.itemIds === order) return { id, title, items, revision: current.revision }
    if ((current?.revision ?? 0) !== revision) throw new RemoteError('片单已变更，请关闭编辑并刷新后重试', 409)
    const change = current
      ? this.db.prepare('UPDATE douban_collections SET title=?, itemIds=?, revision=revision+1 WHERE id=? AND revision=?').run(title, order, id, revision)
      : this.db.prepare('INSERT INTO douban_collections VALUES(?,?,?,1) ON CONFLICT(id) DO NOTHING').run(id, title, order)
    if (!change.changes) throw new RemoteError('片单已变更，请关闭编辑并刷新后重试', 409)
    return { id, title, items, revision: revision + 1 }
  }

  remove(id, { revision }) {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new RemoteError('片单版本无效', 400)
    const { changes } = this.db.prepare('DELETE FROM douban_collections WHERE id=? AND revision=?').run(id, revision)
    if (!changes && this.db.prepare('SELECT 1 FROM douban_collections WHERE id=?').get(id)) {
      throw new RemoteError('片单已变更，请刷新后重试', 409)
    }
    return { ok: true }
  }
}
