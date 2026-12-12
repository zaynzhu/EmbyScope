import { RemoteError } from './emby.js'

const validAverage = value => Number.isFinite(value) && value > 0 && value <= 10
const tmdbKind = link => link.type === 'Series' ? 'shows' : 'movies'
const tmdbKey = link => link?.providerIds.tmdb ? `tmdb:${tmdbKind(link)}:${link.providerIds.tmdb}` : null

export class RatingService {
  constructor(watchlist, douban, trakt) {
    this.watchlist = watchlist
    this.douban = douban
    this.trakt = trakt
    this.db = douban.store.db
    this.jobs = new Map()
  }
  score(key, fallback = null) {
    const cache = key && this.db.prepare('SELECT * FROM public_ratings WHERE key=?').get(key)
    return {
      value: cache ? cache.value : validAverage(fallback) ? fallback : null,
      checkedAt: cache ? new Date(cache.checkedAt).toISOString() : null,
      canRefresh: !!key && (!cache || this.trakt.now() - cache.checkedAt >= 86400000)
    }
  }
  get(id) {
    const { link } = this.watchlist.link('douban', id)
    const item = JSON.parse(this.db.prepare('SELECT data FROM douban_items WHERE id=?').get(id).data)
    return { link, personal: item.rating ?? null, douban: this.score('douban:' + id, item.averageRating),
      tmdb: this.score(tmdbKey(link)), configured: !!this.trakt.read('traktPosterCredentials', true)?.tmdbToken,
      offline: this.douban.offline() }
  }
  async refresh(id, source) {
    if (!['douban', 'tmdb'].includes(source)) throw new RemoteError('评分来源无效', 400)
    const current = this.get(id)
    const link = current.link
    if (source === 'tmdb' && (!link?.providerIds.tmdb || !current.configured)) throw new RemoteError('请先确认作品的 TMDB 编号，并在 Trakt 设置中配置 TMDB', 409)
    if (!current[source].canRefresh) return current
    const key = source === 'douban' ? 'douban:' + id : tmdbKey(link)
    if (!this.jobs.has(key)) {
      const job = source === 'douban' ? this.doubanRating(id, link) : this.tmdbRating(link)
      this.jobs.set(key, job.finally(() => this.jobs.delete(key)))
    }
    try { await this.jobs.get(key) } catch (error) {
      if (error instanceof RemoteError) throw error
      throw new RemoteError('未能读取评分，已保留原有数据', 502)
    }
    // 读取期间用户可能解除或换绑，响应只包含当前关联的结果。
    return this.get(id)
  }
  async doubanRating(id, link) {
    const item = JSON.parse(this.db.prepare('SELECT data FROM douban_items WHERE id=?').get(id).data)
    const signal = this.douban.posterController.signal
    const details = await this.douban.posters.details({ id, type: link?.type || item.type }, signal)
    signal.throwIfAborted()
    if (!details) throw new RemoteError('未找到对应的豆瓣条目', 404)
    const rating = details.rating
    if (rating?.value && (rating.max !== 10 || !validAverage(rating.value))) throw new RemoteError('豆瓣评分格式异常，已保留原有数据', 502)
    const score = rating?.count !== 0 && validAverage(rating?.value) ? rating.value : null
    this.db.prepare('INSERT OR REPLACE INTO public_ratings VALUES(?,?,?)').run('douban:' + id, score, this.trakt.now())
  }
  async tmdbRating(link) {
    const token = this.trakt.read('traktPosterCredentials', true).tmdbToken
    await this.trakt.posters.tmdbDetails(tmdbKind(link), link.providerIds.tmdb, token, this.trakt.posters.controller.signal)
  }
}
