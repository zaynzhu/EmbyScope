import { RemoteError } from './emby.js'
import { allowedPoster } from './douban.js'

export class CacheManagement {
  constructor(service, douban, trakt) {
    this.db = service.store.db
    this.db.function('has_poster_url', { deterministic: true }, value => Number(typeof value === 'string' && allowedPoster(value)))
    // 固定表和筛选条件，不接收客户端指定的表名。仅保留镜像或来源丢失的豆瓣海报不可清理。
    this.categories = new Map([
      ['emby', { table: 'images', removable: '1', busy: () => service.images.size > 0 }],
      ['douban', { table: 'douban_images', busy: () => !!(douban.job || douban.posters.job || douban.posterJobs.size),
        removable: "id IN (SELECT id FROM douban_items WHERE has_poster_url(json_extract(data, '$.posterUrl')))" }],
      ['trakt', { table: 'trakt_posters', where: 'data IS NOT NULL', removable: '1', busy: () => !!(trakt.job || trakt.posters.jobs.size) }],
      ['resources', { table: 'cache', where: "kind LIKE 'resources:%'", removable: '1', busy: () => service.resourceJobs.size > 0 }],
      ['snapshots', { table: 'cache', where: "kind NOT LIKE 'resources:%'" }],
      ['watched', { table: 'trakt_cache' }],
      ['marked', { table: 'douban_items' }]
    ])
  }
  status() {
    const categories = [...this.categories].map(([id, { table, where = '1', removable = '0', busy }]) => {
      const stats = this.db.prepare(`SELECT count(*) AS count, coalesce(sum(octet_length(data)),0) AS bytes,
        count(*) FILTER (WHERE ${removable}) AS removable FROM ${table} WHERE ${where}`).get()
      return { id, ...stats, busy: busy?.() || false }
    })
    const size = this.db.prepare('PRAGMA page_size').get().page_size
    return { categories, databaseBytes: size * this.db.prepare('PRAGMA page_count').get().page_count,
      reusableBytes: size * this.db.prepare('PRAGMA freelist_count').get().freelist_count }
  }
  clear(id) {
    const category = this.categories.get(id)
    if (!category?.removable) throw new RemoteError('该类数据不可清理', 400)
    if (category.busy()) throw new RemoteError('这类缓存正在更新，请稍后重试', 409)
    this.db.prepare(`DELETE FROM ${category.table} WHERE ${category.where || '1'} AND ${category.removable}`).run()
    return this.status()
  }
}
