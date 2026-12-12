import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/server.js'
import { normalizeItem } from '../src/identity.js'
import { ViewingService } from '../src/viewing.js'
import { nextEpisode } from '../src/tracking.js'
import { fixture, movie, episode, media } from './viewing-fixture.js'

test('Trakt 作品详情按类型与整剧编号定位多服资源，记录集合独立且仅查缓存', async t => {
  const { app, request } = await fixture(t)
  app.store.saveCache('a', 'catalog', [media('a', 'film', 'Movie', { Tmdb: '11', Imdb: 'tt11' }), media('a', 'show', 'Series', { Tmdb: '22' })])
  app.store.saveCache('b', 'catalog', [media('b', 'show', 'Series', { Tmdb: '22' }), media('b', 'wrong', 'Series', { Tmdb: '33' }), media('b', 'sameTitle', 'Movie', { Tmdb: '99' }, 'Original Film')])
  const film = await request('/api/trakt/details/movies/1')
  assert.equal(film.status, 200)
  assert.deepEqual(film.data.library.sources.map(source => source.item.id), ['film'])
  assert.deepEqual(film.data.counts, { recent: 1, watched: 1, playback: 0 })
  assert.equal(film.data.records.length, 1)
  const show = await request('/api/trakt/details/shows/2?collection=watched')
  assert.deepEqual(show.data.library.sources.map(source => source.item.key), ['a:show', 'b:show'])
  assert.equal(show.data.records[0].episode, 2)
  assert.equal(show.data.library.sources[0].cache.available, true)
  assert.doesNotMatch(JSON.stringify(show.data), /secret|token|\.invalid/)
})

test('传递编号冲突、Trakt 自身冲突均拒绝关联；缺编号及过期片库不冒充未收录', async t => {
  const { app, viewing } = await fixture(t)
  app.store.saveCache('a', 'catalog', [media('a', 'x', 'Movie', { Tmdb: '11', Imdb: 'tt11' })])
  app.store.saveCache('b', 'catalog', [media('b', 'y', 'Movie', { Tmdb: '12', Imdb: 'tt11' })])
  assert.equal(viewing.detail('movies/1').library.state, 'conflict')
  assert.deepEqual(viewing.detail('movies/1').library.sources, [])
  app.store.saveCache('a', 'catalog', [])
  app.store.saveCache('b', 'catalog', [])
  assert.equal(viewing.detail('movies/1').library.state, 'notFound')
  app.store.db.prepare("UPDATE cache SET updatedAt='2020-01-01T00:00:00Z' WHERE serverId='a' AND kind='catalog'").run()
  assert.equal(viewing.detail('movies/1').library.state, 'unknown')
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind='watched'").run(JSON.stringify([{ ...movie, tmdbId: '999' }]))
  assert.equal(viewing.detail('movies/1').library.state, 'conflict')
  app.store.db.prepare('UPDATE trakt_cache SET data=?').run(JSON.stringify([{ ...movie, tmdbId: null, imdbId: null }]))
  assert.equal(viewing.detail('movies/1').library.state, 'unknown')
})

test('旧中文名缓存可补中文简介与身份，远端失败保留旧详情，离线只读', async t => {
  let count = 0
  let fail = false
  const { app, request } = await fixture(t, async url => {
    count++
    assert.equal(new URL(url).pathname, '/3/movie/11')
    return fail ? new Response(null, { status: 503 }) : Response.json({ id: 11, title: '中文电影', overview: '这是中文简介', genres: [{ name: '剧情' }], release_date: '2000-01-01' })
  })
  app.trakt.posters.configure({ tmdbToken: 'fixture.private.token' })
  app.store.db.prepare('INSERT INTO trakt_metadata VALUES(?,?,?,?)').run('movies/1', '中文电影', null, Date.now())
  const loaded = await request('/api/trakt/details/movies/1?refresh=true')
  assert.equal(loaded.data.work.overview, '这是中文简介')
  assert.deepEqual(loaded.data.work.genres, ['剧情'])
  assert.equal(loaded.data.work.year, 2000)
  assert.equal(count, 1)
  fail = true
  app.store.db.prepare('UPDATE trakt_metadata SET checkedAt=0').run()
  const failed = await request('/api/trakt/details/movies/1?refresh=true')
  assert.equal(failed.data.work.overview, '这是中文简介')
  assert.ok(failed.data.metadataError)
  app.service.offline = true
  const offline = await request('/api/trakt/details/movies/1?refresh=true')
  assert.equal(offline.data.work.overview, '这是中文简介')
  assert.equal(count, 2)
})

test('详情记录分页、本机认证、未知作品与非法集合受保护', async t => {
  const { app, request } = await fixture(t)
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind='watched'").run(JSON.stringify(Array.from({ length: 50 }, (_, index) => ({ ...episode, id: `episode:${index}`, episode: index + 1 }))))
  const page = await request('/api/trakt/details/shows/2?collection=watched&page=3')
  assert.equal(page.data.total, 50)
  assert.equal(page.data.records.length, 2)
  assert.equal(page.data.pages, 3)
  assert.equal((await request('/api/trakt/details/shows/2', 'GET', undefined, { 'x-embyscope-desktop': '' })).status, 403)
  assert.equal((await request('/api/trakt/details/shows/999?refresh=true')).status, 404)
  assert.equal((await request('/api/trakt/details/shows/2?collection=anything')).status, 400)
})

test('追剧下一集按最近实际记录与季集证据判断，重看不跳过当前进度，季末不猜完结', () => {
  const seasons = [{ number: 1, episodes: 8 }, { number: 2, episodes: 10 }]
  const watched = { ...episode, episode: 8 }
  assert.deepEqual(nextEpisode(watched, null, seasons), { season: 2, episode: 1, mode: 'next' })
  assert.deepEqual(nextEpisode(watched, { ...episode, episode: 2, pausedAt: '2026-11-02T00:00:00Z' }, seasons), { season: 1, episode: 2, mode: 'resume' })
  assert.deepEqual(nextEpisode(watched, { ...episode, episode: 2, pausedAt: '2026-10-30T00:00:00Z' }, seasons), { season: 2, episode: 1, mode: 'next' })
  assert.equal(nextEpisode(watched, null, []), null)
  assert.equal(nextEpisode({ ...watched, season: 2, episode: 10 }, null, seasons), null)
  assert.equal(nextEpisode({ ...watched, season: 0 }, null, seasons), null)
})

test('追剧支持自动续播、主动加入、停止追踪及账号隔离，操作仅写本机', async t => {
  const { app, request } = await fixture(t)
  assert.equal((await request('/api/viewing/tracking')).data.total, 0)
  app.service.offline = true
  assert.equal((await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: true })).status, 200)
  assert.equal((await request('/api/viewing/tracking')).data.total, 1)
  assert.equal((await request('/api/trakt/details/shows/2')).data.tracking.following, true)
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind='playback'").run(JSON.stringify([{ ...episode, progress: 20, pausedAt: '2026-11-03T00:00:00Z' }]))
  assert.equal((await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: false })).status, 200)
  assert.equal((await request('/api/viewing/tracking')).data.total, 0)
  app.trakt.write('traktCredentials', { accountId: 'other-user' }, true)
  assert.equal((await request('/api/viewing/tracking')).data.total, 1)
  assert.equal((await request('/api/trakt/details/shows/2')).data.tracking.automatic, true)
  app.trakt.write('traktCredentials', { accountId: 'fixture-user' }, true)
  assert.equal((await request('/api/viewing/tracking')).data.total, 0)
  assert.equal((await request('/api/viewing/tracking', 'PUT', { key: 'movies/1', following: true })).status, 400)
  assert.equal((await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: 'yes' })).status, 400)
  assert.equal((await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: true }, { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: true }, { 'x-embyscope-desktop': '' })).status, 403)
})

test('追剧只根据有效单集快照判定收录，支持合并集，错误和旧格式保持待确认', async t => {
  const { app, request } = await fixture(t)
  app.store.saveCache('a', 'catalog', [media('a', 'show', 'Series', { Tmdb: '22' })])
  app.store.saveCache('a', 'catalogInfo', { mode: 'seasons' })
  app.store.db.prepare('INSERT INTO trakt_details VALUES(?,?)').run('shows/2', JSON.stringify({ seasons: [{ number: 1, episodes: 8 }], checkedAt: new Date().toISOString() }))
  await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: true })
  const initial = (await request('/api/viewing/tracking')).data.items[0]
  assert.deepEqual(initial.target, { season: 1, episode: 3, mode: 'next' })
  assert.equal(initial.state, 'unknown')
  const combined = normalizeItem({ Id: 'e23', Name: '合并集', Type: 'Episode', SeriesId: 'show', ParentIndexNumber: 1, IndexNumber: 2, IndexNumberEnd: 3 }, 'a')
  app.store.saveCache('a', 'episodes:show', [combined])
  assert.equal((await request('/api/viewing/tracking')).data.items[0].state, 'available')
  app.store.db.prepare("UPDATE cache SET error='读取失败' WHERE kind='episodes:show'").run()
  assert.equal((await request('/api/viewing/tracking')).data.items[0].state, 'unknown')
  app.store.saveCache('a', 'episodes:show', [{ ...combined, episodeEnd: null }])
  assert.equal((await request('/api/viewing/tracking')).data.items[0].state, 'notFound')
  const legacy = { ...combined }; delete legacy.episodeNumberingVersion
  app.store.saveCache('a', 'episodes:show', [legacy])
  assert.equal((await request('/api/viewing/tracking')).data.items[0].state, 'unknown')
  app.store.saveCache('a', 'episodes:show', [combined])
  app.store.db.prepare("UPDATE cache SET updatedAt='2020-01-01T00:00:00Z' WHERE kind='episodes:show'").run()
  assert.equal((await request('/api/viewing/tracking')).data.items[0].state, 'unknown')
  // 已看第 2 集只保留这一条事实，不补造第 1 集已看。
  assert.equal((await request('/api/trakt/details/shows/2?collection=watched')).data.total, 1)
})

test('追剧目标资料过期不猜下一集，记录被移除后保留主动追踪并可停止', async t => {
  const { app, request } = await fixture(t)
  await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: true })
  app.store.db.prepare('INSERT INTO trakt_details VALUES(?,?)').run('shows/2', JSON.stringify({ seasons: [{ number: 1, episodes: 8 }], checkedAt: '2020-01-01T00:00:00Z' }))
  assert.equal((await request('/api/viewing/tracking')).data.items[0].target, null)
  app.store.db.exec('DELETE FROM trakt_cache')
  const result = (await request('/api/viewing/tracking')).data
  assert.equal(result.total, 1)
  assert.equal(result.items[0].work.unavailable, true)
  assert.equal((await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: false })).status, 200)
  assert.equal((await request('/api/viewing/tracking')).data.total, 0)
})

test('本地待看支持三来源与手动添加，重复添加不覆盖备注，置顶搜索移除可用', async t => {
  const { app, request } = await fixture(t)
  app.service.offline = true
  app.store.saveCache('a', 'catalog', [media('a', 'film', 'Movie', { Tmdb: '11' })])
  app.store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run('123', 'Movie', JSON.stringify({ id: '123', title: '豆瓣作品', type: 'Movie', rating: 4 }))
  const origins = [{ kind: 'trakt', key: 'movies/1' }, { kind: 'library', serverId: 'a', itemId: 'film' }, { kind: 'douban', key: '123' }, { kind: 'manual' }]
  const ids = []
  for (const origin of origins) {
    const result = await request('/api/viewing/watchlist', 'POST', { origin, title: '手动电影', type: 'Movie' })
    assert.equal(result.status, 200)
    ids.push(result.data.id)
  }
  assert.equal((await request(`/api/viewing/watchlist/${ids[0]}`, 'PUT', { note: '周末看', pinned: true })).status, 200)
  const duplicate = await request('/api/viewing/watchlist', 'POST', { origin: origins[0] })
  assert.equal(duplicate.data.created, false)
  assert.equal(duplicate.data.id, ids[0])
  const list = (await request('/api/viewing/watchlist')).data
  assert.equal(list.total, 4)
  assert.equal(list.items[0].id, ids[0])
  assert.equal(list.items[0].note, '周末看')
  assert.equal(list.items[0].library.state, 'matched')
  assert.equal(list.items.find(item => item.id === ids[2]).library.state, 'unknown')
  assert.equal(list.items.find(item => item.id === ids[3]).library.state, 'unknown')
  assert.equal((await request('/api/viewing/watchlist?q=周末')).data.total, 1)
  assert.equal((await request(`/api/viewing/watchlist/${ids[0]}`, 'DELETE', {})).status, 200)
  assert.equal((await request('/api/viewing/watchlist')).data.total, 3)
  assert.equal((await request('/api/viewing/library-item?serverId=a&itemId=film')).data.id, 'film')
  assert.equal((await request('/api/viewing/douban-item?id=123')).data.rating, 4)
})

test('待看在断开来源后保留，连接更换不沿旧内部 ID 打开新资源，写入受保护', async t => {
  const { app, request } = await fixture(t)
  app.store.saveCache('a', 'catalog', [media('a', 'film', 'Movie', { Tmdb: '11' })])
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'library', serverId: 'a', itemId: 'film' } })
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  app.trakt.disconnect()
  app.store.db.prepare("UPDATE servers SET revision=revision+1 WHERE id='a'").run()
  const list = (await request('/api/viewing/watchlist')).data
  assert.equal(list.total, 2)
  assert.ok(list.items.every(item => !item.sourceAvailable))
  const id = list.items[0].id
  assert.equal((await request(`/api/viewing/watchlist/${id}`, 'PUT', { note: 'x'.repeat(4001), pinned: false })).status, 400)
  assert.equal((await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'manual' }, title: '', type: 'Movie' })).status, 400)
  assert.equal((await request('/api/viewing/watchlist', 'POST', {}, { origin: 'https://foreign.invalid' })).status, 403)
  assert.equal((await request(`/api/viewing/watchlist/${id}`, 'DELETE', {}, { 'x-embyscope-desktop': '' })).status, 403)
})

test('待看片单与追剧偏好经完整备份及重启仍保留', async t => {
  const { app, request } = await fixture(t)
  const { copyDataDirectory } = await import('../desktop/backend/data-transfer.js')
  const { WatchlistService } = await import('../src/watchlist.js')
  const directory = mkdtempSync(join(tmpdir(), 'embyscope-watchlist-backup-'))
  const added = await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'manual' }, title: '持久保存', type: 'Movie' })
  await request(`/api/viewing/watchlist/${added.data.id}`, 'PUT', { pinned: true, note: '备份里的备注' })
  await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: true })
  const source = app.store.db.prepare('PRAGMA database_list').get().file
  await copyDataDirectory(join(source, '..'), join(directory, 'copy'))
  const copied = createApp({ dataDir: join(directory, 'copy'), scheduler: false, offline: true })
  try {
    const watchlist = new WatchlistService(new ViewingService(copied.service, copied.trakt))
    const result = watchlist.list(new URLSearchParams())
    assert.equal(result.items[0].id, added.data.id)
    assert.equal(result.items[0].note, '备份里的备注')
    assert.equal(result.items[0].pinned, true)
    assert.equal(copied.store.db.prepare('SELECT following FROM viewing_tracking').get().following, 1)
  } finally { await copied.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('统一搜索一次返回三来源与个人评分，可靠编号共享中文别名但不合并来源', async t => {
  const { app, request } = await fixture(t)
  app.service.offline = true
  app.store.saveCache('a', 'catalog', [media('a', 'film', 'Movie', { Tmdb: '11', Imdb: 'tt11' }, 'Original Film')])
  app.store.db.prepare('INSERT INTO trakt_metadata VALUES(?,?,?,?)').run('movies/1', '中文电影', null, Date.now())
  app.store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run('123', 'Movie', JSON.stringify({ id: '123', title: '中文电影', altTitle: 'Original Film', type: 'Movie', rating: 4, comment: '自己的短评' }))
  for (const q of ['中文电影', 'Original Film']) {
    const result = (await request(`/api/viewing/search?q=${encodeURIComponent(q)}`)).data
    assert.equal(result.library.total, 1)
    assert.equal(result.trakt.total, 1)
    assert.equal(result.douban.total, 1)
    assert.equal(result.douban.items[0].rating, 4)
    assert.equal(result.douban.items[0].comment, '自己的短评')
    assert.equal(result.library.items[0].serverId, 'a')
    assert.equal(result.trakt.items[0].key, 'movies/1')
    assert.doesNotMatch(JSON.stringify(result), /secret|token|\.invalid/)
  }
  const empty = (await request('/api/viewing/search?q=不存在')).data
  assert.equal(empty.library.total + empty.trakt.total + empty.douban.total, 0)
  assert.equal((await request('/api/viewing/search?q=')).data.library.total, 0)
})

test('搜索分页按来源独立，冲突编号不传播别名，未同步不冒充全部已搜索', async t => {
  const { app, request } = await fixture(t)
  app.store.saveCache('a', 'catalog', Array.from({ length: 14 }, (_, index) => media('a', `film${index}`, 'Movie', { Tmdb: String(index + 100) }, `搜索电影${index}`)))
  app.store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run('123', 'Movie', JSON.stringify({ id: '123', title: '搜索电影', type: 'Movie' }))
  const result = (await request('/api/viewing/search?q=搜索&libraryPage=3&doubanPage=99')).data
  assert.equal(result.library.total, 14)
  assert.equal(result.library.items.length, 2)
  assert.equal(result.library.page, 3)
  assert.equal(result.douban.page, 1)
  app.store.saveCache('a', 'catalog', [media('a', 'conflict', 'Movie', { Tmdb: '11', Imdb: 'tt99' }, '冲突别名')])
  const conflict = (await request('/api/viewing/search?q=冲突别名')).data
  assert.equal(conflict.library.total, 1)
  assert.equal(conflict.trakt.total, 0)
  app.store.db.prepare("DELETE FROM cache WHERE serverId='b' AND kind='catalog'").run()
  assert.equal((await request('/api/viewing/search?q=冲突')).data.libraryComplete, false)
  assert.equal((await request('/api/viewing/search?q=搜索', 'GET', undefined, { 'x-embyscope-desktop': '' })).status, 403)
})

test('今日首页先筛选可看作品再截取，不漏第二页追剧和片单，过期证据不推荐', async t => {
  const { app, request } = await fixture(t)
  const watched = Array.from({ length: 13 }, (_, index) => ({ ...episode, id: `episode:${100 + index}`, showId: String(100 + index), showTmdbId: String(1000 + index), watchedAt: `2026-11-${String(20 - index).padStart(2, '0')}T00:00:00Z` }))
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind='watched'").run(JSON.stringify(watched))
  for (const item of watched) {
    const key = `shows/${item.showId}`
    app.store.db.prepare('INSERT INTO trakt_details VALUES(?,?)').run(key, JSON.stringify({ seasons: [{ number: 1, episodes: 8 }], checkedAt: new Date().toISOString() }))
    assert.equal((await request('/api/viewing/tracking', 'PUT', { key, following: true })).status, 200)
  }
  app.store.saveCache('a', 'catalog', [media('a', 'show', 'Series', { Tmdb: '1012' }), media('a', 'film', 'Movie', { Tmdb: '11' })])
  app.store.saveCache('a', 'catalogInfo', { mode: 'seasons' })
  app.store.saveCache('a', 'episodes:show', [normalizeItem({ Id: 'e3', Type: 'Episode', SeriesId: 'show', ParentIndexNumber: 1, IndexNumber: 3 }, 'a')])
  const saved = (await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })).data
  for (let index = 0; index < 12; index++) await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'manual' }, title: `尚未关联 ${index}`, type: 'Movie' })
  app.store.db.prepare("UPDATE viewing_watchlist SET createdAt='2020-01-01T00:00:00Z' WHERE id=?").run(saved.id)
  const result = (await request('/api/viewing/today')).data
  assert.equal(result.nextTotal, 1)
  assert.equal(result.next[0].work.key, 'shows/112')
  assert.equal(result.watchlistTotal, 1)
  assert.equal(result.watchlist[0].id, saved.id)
  assert.equal(result.trackedTotal, 13)
  assert.equal(result.savedTotal, 13)
  assert.equal(result.playback.length, 0)
  app.store.db.prepare("UPDATE cache SET updatedAt='2020-01-01T00:00:00Z' WHERE kind IN ('catalog','episodes:show')").run()
  const stale = (await request('/api/viewing/today')).data
  assert.equal(stale.nextTotal, 0)
  assert.equal(stale.watchlistTotal, 0)
  assert.equal((await request('/api/viewing/today', 'GET', undefined, { 'x-embyscope-desktop': '' })).status, 403)
})

test('今日首页续播按作品保留并可离线读取，未连接 Trakt 时展示服务器续播', async t => {
  const { app, request } = await fixture(t)
  app.service.offline = true
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind='playback'").run(JSON.stringify([{ ...episode, progress: 35, posterPath: 'api/trakt/posters/shows/2', pausedAt: '2026-11-02T00:00:00Z' }]))
  const result = (await request('/api/viewing/today')).data
  assert.equal(result.playback.length, 1)
  assert.equal(result.playback[0].progress, 35)
  assert.equal(result.resume.length, 0)
  app.trakt.disconnect()
  app.store.saveCache('a', 'resume', [{ ...media('a', 'film', 'Movie', { Tmdb: '11' }), lastPlayed: '2026-11-02T00:00:00Z' }])
  const fallback = (await request('/api/viewing/today')).data
  assert.equal(fallback.playback.length, 0)
  assert.equal(fallback.resume[0].id, 'film')
  assert.equal(fallback.nextTotal, 0)
})

test('中文展示贯通片库搜索详情与片单，保留原名且不改源快照，缓存变化立即生效', async t => {
  const { app, request } = await fixture(t)
  app.service.offline = true
  const film = media('a', 'film', 'Movie', { Tmdb: '11', Imdb: 'tt11' }, 'Original Film')
  app.store.saveCache('a', 'catalog', [film, media('a', 'wrong-type', 'Series', { Tmdb: '11' }, 'Same ID Series')])
  app.store.db.prepare('INSERT INTO trakt_metadata VALUES(?,?,?,?)').run('movies/1', '中文电影', null, Date.now())
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'library', serverId: 'a', itemId: 'film' } })
  for (const q of ['中文电影', 'Original Film']) {
    const library = (await request(`/api/library?q=${encodeURIComponent(q)}`)).data
    assert.equal(library.total, 1)
    assert.equal(library.items[0].title, '中文电影')
    assert.equal(library.items[0].originalTitle, 'Original Film')
    const watchlist = (await request(`/api/viewing/watchlist?q=${encodeURIComponent(q)}`)).data
    assert.equal(watchlist.total, 1)
    assert.equal(watchlist.items[0].work.title, '中文电影')
  }
  const detail = (await request('/api/items/a/film')).data
  assert.equal(detail.title, '中文电影')
  assert.equal(detail.duplicateSources[0].originalTitle, 'Original Film')
  assert.equal((await request('/api/viewing/library-item?serverId=a&itemId=film')).data.title, '中文电影')
  const search = (await request('/api/viewing/search?q=Original')).data
  assert.equal(search.library.items[0].title, '中文电影')
  assert.equal(search.trakt.items.find(item => item.key === 'movies/1').title, '中文电影')
  assert.equal((await request('/api/viewing/today')).data.watchlist[0].work.title, '中文电影')
  assert.equal(app.store.cache('a', 'catalog').data[0].title, 'Original Film')
  assert.equal(app.service.findItem('a', 'wrong-type').title, 'Same ID Series')
  app.store.db.prepare('UPDATE trakt_metadata SET localizedTitle=?').run('更新后的中文名')
  assert.equal((await request('/api/items/a/film')).data.title, '更新后的中文名')
  app.trakt.posters.clear()
  assert.equal((await request('/api/items/a/film')).data.title, 'Original Film')
})

test('名称传播检查全部服务器的传递冲突，不串电影与整剧或单集标题', async t => {
  const { app, request } = await fixture(t)
  app.service.offline = true
  app.store.db.prepare('INSERT INTO trakt_metadata VALUES(?,?,?,?)').run('movies/1', '中文电影', null, Date.now())
  app.store.db.prepare('INSERT INTO trakt_metadata VALUES(?,?,?,?)').run('shows/2', '中文剧名', null, Date.now())
  app.store.saveCache('a', 'catalog', [media('a', 'film', 'Movie', { Tmdb: '11', Imdb: 'tt11' }, 'Original Film'), media('a', 'series', 'Series', { Tmdb: '22' }, 'Original Show'), media('a', 'same-number', 'Series', { Tmdb: '11' }, 'Another Show')])
  app.store.saveCache('b', 'catalog', [media('b', 'conflict', 'Movie', { Tmdb: '999', Imdb: 'tt11' })])
  const library = (await request('/api/library?server=a')).data
  assert.equal(library.items.find(item => item.id === 'film').title, 'Original Film')
  assert.equal(library.items.find(item => item.id === 'same-number').title, 'Another Show')
  assert.equal(library.items.find(item => item.id === 'series').title, '中文剧名')
  app.store.saveCache('a', 'resume', [normalizeItem({ Id: 'episode', Type: 'Episode', Name: 'Pilot', SeriesId: 'series', SeriesName: 'Original Show', ParentIndexNumber: 1, IndexNumber: 2 }, 'a')])
  const home = (await request('/api/home?server=a')).data
  assert.equal(home.resume[0].title, 'Pilot')
  assert.equal(home.resume[0].seriesName, '中文剧名')
})

test('入库提示通过真实同步保存入口比较有效基线，首次读取不提示，已读持久化且不重复', async t => {
  const { app, request } = await fixture(t)
  app.store.db.prepare("UPDATE cache SET updatedAt=? WHERE kind='catalog'").run(new Date(Date.now() - 1000).toISOString())
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  app.store.db.prepare('UPDATE servers SET secret=?').run(app.store.encrypt({ token: 'fixture-token', userId: 'fixture-user' }))
  app.service.client = {
    catalog: async () => ({ mode: 'full', items: [{ Id: 'film', Type: 'Movie', Name: 'Original Film', ProviderIds: { Tmdb: '11' } }] }),
    request: async (_, path) => path.includes('/Latest') ? [] : { Items: [] }
  }
  await app.service.refresh('a', { full: true })
  const result = (await request('/api/viewing/arrivals')).data
  assert.equal(result.error, null)
  assert.equal(result.total, 1)
  assert.equal(result.unread, 1)
  assert.equal(result.items[0].destination.kind, 'watchlist')
  assert.deepEqual(result.items[0].sources, ['来源 a'])
  const target = '/api/viewing/arrivals/' + result.items[0].id + '/target'
  assert.equal((await request(target)).data.item?.key, 'a:film')
  assert.equal((await request('/api/viewing/arrivals')).data.unread, 1)
  app.store.saveCache('a', 'catalog', [media('a', 'film', 'Movie', { Tmdb: '99' }, movie.title)])
  assert.equal((await request(target)).status, 404)
  app.store.saveCache('a', 'catalog', [media('a', 'new', 'Movie', { Tmdb: '11' })])
  assert.equal((await request(target)).data.item.key, 'a:new')
  await app.service.refresh('a', { full: true })
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
  assert.equal((await request(`/api/viewing/arrivals/${result.items[0].id}`, 'PUT', {})).status, 200)
  assert.equal((await request('/api/viewing/arrivals')).data.unread, 0)
  assert.ok(app.store.db.prepare('SELECT readAt FROM viewing_arrivals').get().readAt)
  assert.equal((await request('/api/viewing/arrivals', 'GET', undefined, { 'x-embyscope-desktop': '' })).status, 403)
  assert.equal((await request(`/api/viewing/arrivals/${result.items[0].id}`, 'PUT', {}, { origin: 'https://other.invalid' })).status, 403)
  const newItem = await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'library', serverId: 'a', itemId: 'film' } })
  assert.equal(newItem.status, 200)
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
})

test('入库提示拒绝过期基线、失败恢复、换连接与取消关注制造的新增', async t => {
  const { app, request } = await fixture(t)
  const film = media('a', 'film', 'Movie', { Tmdb: '11' })
  const missing = () => {
    app.store.saveCache('a', 'catalog', [])
    app.store.saveCache('b', 'catalog', [])
    app.store.db.prepare("UPDATE cache SET updatedAt=? WHERE kind='catalog'").run(new Date(Date.now() - 1000).toISOString())
    app.service.onSnapshot({ serverId: 'a', kind: 'catalog' })
  }
  const available = () => { app.store.saveCache('a', 'catalog', [film]); app.service.onSnapshot({ serverId: 'a', kind: 'catalog' }) }
  const assertMissing = () => assert.equal(app.store.db.prepare("SELECT json_extract(data,'$.state') AS state FROM viewing_arrival_baselines").get()?.state, 'missing')
  missing()
  const saved = (await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })).data
  assertMissing()
  app.store.db.prepare("UPDATE viewing_arrival_baselines SET data=json_set(data,'$.validUntil',0)").run()
  available()
  assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  missing()
  assertMissing()
  app.service.failCache(app.store.server('a'), 'catalog', new Error('模拟失败'))
  app.service.onSnapshot()
  available()
  assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  missing()
  assertMissing()
  app.store.db.prepare("UPDATE servers SET revision=revision+1 WHERE id='a'").run()
  available()
  assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  missing()
  assertMissing()
  await request(`/api/viewing/watchlist/${saved.id}`, 'DELETE')
  available()
  assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
})

test('追剧入库提示由按剧读取触发，账号与目标集隔离，读取失败不生成提示', async t => {
  const { app, request } = await fixture(t)
  app.store.saveCache('a', 'catalog', [media('a', 'show', 'Series', { Tmdb: '22' })])
  app.store.saveCache('a', 'catalogInfo', { mode: 'seasons' })
  const raw = number => ({ Id: `e${number}`, Type: 'Episode', SeriesId: 'show', Name: '单集', ParentIndexNumber: 1, IndexNumber: number })
  app.store.saveCache('a', 'episodes:show', [normalizeItem(raw(2), 'a')])
  app.store.db.prepare("UPDATE cache SET updatedAt=? WHERE kind='episodes:show'").run(new Date(Date.now() - 1000).toISOString())
  app.store.db.prepare('INSERT INTO trakt_details VALUES(?,?)').run('shows/2', JSON.stringify({ seasons: [{ number: 1, episodes: 8 }], checkedAt: new Date().toISOString() }))
  app.store.db.prepare('UPDATE servers SET secret=?').run(app.store.encrypt({ token: 'fixture', userId: 'fixture-user' }))
  await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: true })
  app.service.client = { episodes: async () => [raw(2), raw(3)] }
  await app.service.readEpisodes('a', 'show', true)
  const result = (await request('/api/viewing/arrivals')).data
  assert.equal(result.total, 1)
  assert.equal(result.items[0].destination.episode, 3)
  const id = result.items[0].id
  const target = '/api/viewing/arrivals/' + id + '/target'
  assert.equal((await request(target)).data.key, 'shows/2')
  app.trakt.write('traktCredentials', { accountId: 'another-account' }, true)
  assert.equal((await request(target)).status, 404)
  assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  assert.equal((await request(`/api/viewing/arrivals/${id}`, 'PUT', {})).status, 404)
  app.trakt.write('traktCredentials', { accountId: 'fixture-user' }, true)
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind IN ('recent','watched')").run(JSON.stringify([{ ...episode, episode: 3 }]))
  app.trakt.onSnapshot()
  app.store.db.prepare("DELETE FROM cache WHERE kind='episodeAttempt:show'").run()
  app.service.client.episodes = async () => { throw new Error('模拟读取失败') }
  await app.service.readEpisodes('a', 'show', true)
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
  app.store.db.prepare("DELETE FROM cache WHERE kind='episodeAttempt:show'").run()
  app.service.client.episodes = async () => [raw(2), raw(3), raw(4)]
  await app.service.readEpisodes('a', 'show', true)
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
})

test('入库提示和已读状态经完整备份恢复保留，重启不重放旧收录', async t => {
  const { app, request } = await fixture(t)
  const { copyDataDirectory } = await import('../desktop/backend/data-transfer.js')
  const { ArrivalService } = await import('../src/arrivals.js')
  const { TrackingService } = await import('../src/tracking.js')
  const { WatchlistService } = await import('../src/watchlist.js')
  app.store.db.prepare("UPDATE cache SET updatedAt=? WHERE kind='catalog'").run(new Date(Date.now() - 1000).toISOString())
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  app.store.saveCache('a', 'catalog', [media('a', 'film', 'Movie', { Tmdb: '11' })])
  app.service.onSnapshot({ serverId: 'a', kind: 'catalog' })
  const result = (await request('/api/viewing/arrivals')).data
  assert.equal(result.total, 1)
  await request(`/api/viewing/arrivals/${result.items[0].id}`, 'PUT', {})
  const directory = mkdtempSync(join(tmpdir(), 'embyscope-arrival-backup-'))
  const source = app.store.db.prepare('PRAGMA database_list').get().file
  await copyDataDirectory(join(source, '..'), join(directory, 'copy'))
  const copied = createApp({ dataDir: join(directory, 'copy'), scheduler: false, offline: true })
  try {
    const viewing = new ViewingService(copied.service, copied.trakt)
    const arrivals = new ArrivalService(viewing, new TrackingService(viewing), new WatchlistService(viewing))
    const restored = arrivals.list(new URLSearchParams())
    assert.equal(restored.total, 1)
    assert.equal(restored.unread, 0)
    assert.equal(restored.items[0].id, result.items[0].id)
    arrivals.observe({ serverId: 'a', kind: 'catalog' })
    assert.equal(arrivals.list(new URLSearchParams()).total, 1)
  } finally { await copied.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('月度回顾按本地月界归类作品，两集合不重复计数，豆瓣评分独立保留', async t => {
  const { app, viewing, request } = await fixture(t)
  const { monthlyReview } = await import('../src/monthly.js')
  const boundary = { ...movie, watchedAt: '2026-10-31T16:30:00Z' }
  const show = { ...episode, watchedAt: '2026-11-01T02:00:00Z' }
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind IN ('recent','watched')").run(JSON.stringify([boundary, show, { ...show, id: 'episode:4', episode: 3 }]))
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind='playback'").run(JSON.stringify([{ ...movie, traktId: '99', pausedAt: '2026-11-01T01:00:00Z', watchedAt: null }]))
  app.store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run('123', 'Movie', JSON.stringify({ id: '123', title: '自己的电影', type: 'Movie', date: '2026-11-01', rating: 4, comment: '自己的短评' }))
  app.store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run('124', 'Series', JSON.stringify({ id: '124', title: '旧剧', type: 'Series', date: '2026-10-31', rating: 2 }))
  const now = Date.parse('2026-11-10T00:00:00Z')
  const shanghai = monthlyReview(viewing, new URLSearchParams({ month: '2026-11', timeZone: 'Asia/Shanghai' }), now)
  assert.equal(shanghai.trakt.total, 2)
  assert.equal(shanghai.trakt.movies, 1)
  assert.equal(shanghai.trakt.series, 1)
  assert.equal(shanghai.douban.total, 1)
  assert.equal(shanghai.douban.items[0].rating, 4)
  assert.equal(shanghai.douban.items[0].comment, '自己的短评')
  assert.equal(shanghai.trakt.items.find(item => item.work.key === 'movies/1').date, '2026-11-01')
  const utc = monthlyReview(viewing, new URLSearchParams({ month: '2026-11', timeZone: 'UTC' }), now)
  assert.equal(utc.trakt.total, 1)
  assert.equal(utc.douban.total, 1)
  assert.ok(utc.months.includes('2026-10'))
  assert.match(shanghai.note, /不代表完整观看次数或时长/)
  assert.equal((await request('/api/viewing/monthly?month=2026-13')).status, 400)
  assert.equal((await request('/api/viewing/monthly?timeZone=Invalid')).status, 400)
  assert.equal((await request('/api/viewing/monthly', 'GET', undefined, { 'x-embyscope-desktop': '' })).status, 403)
})

test('月度回顾独立分页、空态、无效和未来日期不计入，离线无远端请求', async t => {
  const { app, viewing, request } = await fixture(t)
  const { monthlyReview } = await import('../src/monthly.js')
  app.service.offline = true
  const records = Array.from({ length: 8 }, (_, index) => ({ ...movie, id: `movie:${index + 10}`, traktId: String(index + 10), watchedAt: '2026-11-01T00:00:00Z' }))
  records.push({ ...movie, watchedAt: null }, { ...movie, traktId: '90', watchedAt: '2099-01-01T00:00:00Z' }, { ...movie, traktId: '91', watchedAt: '0001-01-01T00:00:00Z' }, { ...movie, traktId: '92', watchedAt: '2026-02-30T00:00:00Z' })
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind IN ('recent','watched')").run(JSON.stringify(records))
  for (let index = 0; index < 8; index++) app.store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run(String(100 + index), 'Movie', JSON.stringify({ id: String(100 + index), title: '电影', type: 'Movie', date: '2026-11-01' }))
  for (const [id, date] of [['199', '2026-02-30'], ['198', '2099-01-01'], ['197', null]]) app.store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run(id, 'Movie', JSON.stringify({ id, title: '日期不明', type: 'Movie', date }))
  const result = monthlyReview(viewing, new URLSearchParams({ month: '2026-11', traktPage: '2' }), Date.parse('2026-11-10T00:00:00Z'))
  assert.equal(result.trakt.total, 8)
  assert.equal(result.trakt.items.length, 2)
  assert.equal(result.trakt.page, 2)
  assert.equal(result.douban.page, 1)
  assert.equal(result.douban.items.length, 6)
  assert.equal(result.ignoredTraktDates, 8)
  assert.equal(result.ignoredDoubanDates, 3)
  const empty = (await request('/api/viewing/monthly?month=2025-01')).data
  assert.equal(empty.trakt.total, 0)
  assert.equal(empty.douban.total, 0)
  assert.equal(empty.trakt.pages, 1)
  const page = (await request('/api/viewing/monthly?month=2026-11&doubanPage=2')).data
  assert.equal(page.trakt.page, 1)
  assert.equal(page.douban.page, 2)
})

test('全库同步中读取提示页不吞掉尚未完成提交的入库变化', async t => {
  const { app, request } = await fixture(t)
  app.store.db.prepare("UPDATE cache SET updatedAt=? WHERE kind='catalog'").run(new Date(Date.now() - 1000).toISOString())
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  app.store.db.prepare('UPDATE servers SET secret=?').run(app.store.encrypt({ token: 'fixture', userId: 'fixture' }))
  let resumeViews, enteredViews
  const waiting = new Promise(resolve => { enteredViews = resolve })
  const gate = new Promise(resolve => { resumeViews = resolve })
  app.service.client = {
    catalog: async () => ({ mode: 'full', items: [{ Id: 'film', Type: 'Movie', Name: 'Original Film', ProviderIds: { Tmdb: '11' } }] }),
    request: async (_, path) => {
      if (path.endsWith('/Views')) { enteredViews(); await gate }
      return path.includes('/Latest') ? [] : { Items: [] }
    }
  }
  const sync = app.service.refresh('a', { full: true })
  await waiting
  try {
    assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
    assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  } finally { resumeViews() }
  await sync
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
})

test('另一台服务器先完成校准不会提前确认正在同步的入库变化', async t => {
  const { app, request } = await fixture(t)
  app.store.db.prepare("UPDATE cache SET updatedAt=? WHERE kind='catalog'").run(new Date(Date.now() - 1000).toISOString())
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  app.store.db.prepare('UPDATE servers SET secret=?').run(app.store.encrypt({ token: 'fixture', userId: 'fixture' }))
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const film = { Id: 'film', Type: 'Movie', Name: 'Original Film', ProviderIds: { Tmdb: '11' } }
  app.service.client = {
    catalog: async row => ({ mode: 'full', items: row.id === 'a' ? [film] : [] }),
    request: async (row, path) => {
      if (row.id === 'a' && path.endsWith('/Views')) {
        entered.resolve()
        await gate.promise
      }
      return path.includes('/Latest') ? [] : { Items: [] }
    }
  }
  const sync = app.service.refresh('a')
  await entered.promise
  try {
    await app.service.refresh('b')
    app.service.onSnapshot({ serverId: 'a', kind: 'episodes:other' })
    assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  } finally { gate.resolve() }
  await sync
  const result = (await request('/api/viewing/arrivals')).data
  assert.equal(result.total, 1)
  assert.deepEqual(result.items[0].sources, ['来源 a'])
})

function scheduledCatalog(app) {
  app.store.db.prepare('UPDATE servers SET secret=?').run(app.store.encrypt({ token: 'fixture', userId: 'fixture' }))
  app.service.updateSettings({ automaticUpdates: true })
  const film = { Id: 'film', Type: 'Movie', Name: 'Original Film', ProviderIds: { Tmdb: '11' } }
  app.service.client = {
    catalog: async row => ({ mode: 'full', items: row.id === 'a' ? [film] : [] }),
    request: async (_, path) => path.includes('/Latest') ? [] : { Items: [] }
  }
}

test('定时校准按任务开始时核验未收录基线，四档周期、调度延迟和长分页均能提醒一次', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { app, request } = await fixture(t)
  app.service.deleteServer('b')
  scheduledCatalog(app)
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  let total = 0
  for (const hours of [12, 24, 48, 168]) {
    app.store.db.prepare('UPDATE servers SET fullHours=?').run(hours)
    app.store.saveCache('a', 'catalog', [])
    app.service.onSnapshot()
    t.mock.timers.tick(hours * 3600000 + (hours === 12 ? 0 : 30000))
    app.trakt.onSnapshot()
    app.service.tick()
    t.mock.timers.tick(120000)
    await app.service.drain()
    assert.equal(app.service.history.list(app.store.servers()).items[0].state, 'completed')
    assert.equal((await request('/api/viewing/arrivals')).data.total, ++total)
    await app.service.refresh('a')
    assert.equal((await request('/api/viewing/arrivals')).data.total, total)
  }
})

test('完整校准周期短于轻量周期时仍按期提醒，失败后保留重试间隔', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { app, request } = await fixture(t)
  app.service.deleteServer('b')
  scheduledCatalog(app)
  app.store.db.prepare('UPDATE servers SET fullHours=12,lightMinutes=1440').run()
  app.store.saveCache('a', 'fullAttempt', { at: Date.now() })
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  t.mock.timers.tick(12 * 3600000)
  app.service.tick()
  await app.service.drain()
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
  const fail = t.mock.fn(async () => { throw new Error('模拟失败') })
  app.service.client.catalog = fail
  t.mock.timers.tick(12 * 3600000)
  app.service.tick()
  await app.service.drain()
  t.mock.timers.tick(30000)
  app.service.tick()
  await app.service.drain()
  assert.equal(fail.mock.callCount(), 1)
})

test('准点自动校准排在轻量更新后面，等待期间未收录基线仍然有效', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { app, request } = await fixture(t)
  app.service.deleteServer('b')
  scheduledCatalog(app)
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  const gate = Promise.withResolvers()
  const previous = app.service.client.request
  app.service.client.request = async (...args) => {
    await gate.promise
    return previous(...args)
  }
  t.mock.timers.tick(86400000 - 5000)
  const light = app.service.refresh('a', { full: false })
  try {
    t.mock.timers.tick(10000)
    app.service.tick()
    t.mock.timers.tick(120000)
    app.service.tick()
    app.trakt.onSnapshot()
  } finally { gate.resolve() }
  await light
  assert.equal(app.service.history.list(app.store.servers()).items[0].mode, 'full')
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
})

test('多服同时到期时，空片库先完成也保留另一台正在校准的有效基线', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { app, request } = await fixture(t)
  scheduledCatalog(app)
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  const gate = Promise.withResolvers()
  const catalog = app.service.client.catalog
  app.service.client.catalog = async row => {
    if (row.id === 'a') await gate.promise
    return catalog(row)
  }
  t.mock.timers.tick(86400000 + 5000)
  app.service.tick()
  try {
    t.mock.timers.tick(120000)
    await app.service.refresh('b')
    assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  } finally { gate.resolve() }
  await app.service.drain()
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
})

for (const [first, delay] of [['a', 0], ['b', 0], ['b', 90000]]) {
  test(`两服相隔两分钟到期，${first} 先完成，第二台${delay ? '延误时不误报' : '准点时提醒电影与下一集'}`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    const { app, request } = await fixture(t)
    scheduledCatalog(app)
    app.store.db.prepare('UPDATE servers SET fullHours=12').run()
    t.mock.timers.tick(120000)
    const series = { Id: 'show', Type: 'Series', Name: '演示剧', ProviderIds: { Tmdb: '22' } }
    const raw = number => ({ Id: 'e' + number, Type: 'Episode', SeriesId: 'show', ParentIndexNumber: 1, IndexNumber: number })
    app.store.saveCache('a', 'catalog', [series, raw(2)].map(item => normalizeItem(item, 'a')))
    app.store.db.prepare('INSERT INTO trakt_details VALUES(?,?)').run('shows/2', JSON.stringify({ seasons: [{ number: 1, episodes: 8 }], checkedAt: new Date().toISOString() }))
    await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: true })
    await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
    const gates = { a: Promise.withResolvers(), b: Promise.withResolvers() }
    const catalog = app.service.client.catalog
    app.service.client.catalog = async row => {
      await gates[row.id].promise
      const result = await catalog(row)
      if (row.id === 'a') result.items.push(series, raw(2), raw(3))
      return result
    }
    t.mock.timers.tick(12 * 3600000 - 120000)
    app.store.db.prepare("UPDATE servers SET attemptedAt=? WHERE id='a'").run(new Date().toISOString())
    app.service.tick()
    t.mock.timers.tick(120000 + delay)
    app.service.tick()
    try {
      t.mock.timers.tick(60000)
      gates[first].resolve()
      await app.service.refresh(first)
    } finally {
      gates.a.resolve()
      gates.b.resolve()
    }
    await app.service.drain()
    const notices = (await request('/api/viewing/arrivals')).data.items
    assert.deepEqual(notices.map(notice => notice.destination.kind).sort(), delay ? [] : ['tracking', 'watchlist'])
    for (const notice of notices) assert.deepEqual(notice.sources, ['来源 a'])
  })
}

test('长时间离线后补跑、过期后手动校准、失败后恢复均不产生新入库', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { app, request } = await fixture(t)
  app.service.deleteServer('b')
  scheduledCatalog(app)
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  for (const mode of ['late', 'manual', 'failure']) {
    app.store.saveCache('a', 'catalog', [])
    app.service.onSnapshot()
    t.mock.timers.tick(86400000 + (mode === 'late' ? 3600000 : 10000))
    if (mode === 'failure') {
      app.service.client.catalog = async () => { throw new Error('模拟失败') }
      app.service.tick()
      await app.service.drain()
      scheduledCatalog(app)
    }
    await app.service.refresh('a', { automatic: mode !== 'manual' })
    assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  }
})

test('同一次首页计算只解析一次每服片库，提示翻页不重写基线，下次请求立即采用新快照', async t => {
  const { app, request } = await fixture(t)
  const series = media('a', 'show', 'Series', { Tmdb: '22' })
  const film = media('a', 'film', 'Movie', { Tmdb: '11' })
  const third = normalizeItem({ Id: 'e3', Type: 'Episode', SeriesId: 'show', ParentIndexNumber: 1, IndexNumber: 3 }, 'a')
  app.store.saveCache('a', 'catalog', [film, series, third])
  app.store.db.prepare('INSERT INTO trakt_details VALUES(?,?)').run('shows/2', JSON.stringify({ seasons: [{ number: 1, episodes: 8 }], checkedAt: new Date().toISOString() }))
  await request('/api/viewing/tracking', 'PUT', { key: 'shows/2', following: true })
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })
  const cache = t.mock.method(app.store, 'cache')
  const today = (await request('/api/viewing/today')).data
  assert.equal(today.watchlistTotal, 1)
  assert.equal(today.nextTotal, 1)
  assert.deepEqual(cache.mock.calls.filter(call => call.arguments[1] === 'catalog').map(call => call.arguments[0]), ['a', 'b'])
  const changes = () => app.store.db.prepare('SELECT total_changes() AS n').get().n
  const before = changes()
  await request('/api/viewing/arrivals')
  await request('/api/viewing/arrivals?page=2')
  assert.equal(changes(), before)
  app.store.saveCache('a', 'catalog', [series])
  const updated = (await request('/api/viewing/today')).data
  assert.equal(updated.watchlistTotal, 0)
  assert.equal(updated.nextTotal, 0)
})

test('按快照索引匹配保留跨组件桥接、来源顺序及间接冲突，不串其他待看作品', async t => {
  const { app, request } = await fixture(t)
  const a = media('a', 'i', 'Movie', { Imdb: 'tt11' })
  const b = media('b', 't', 'Movie', { Tmdb: '11' })
  app.store.saveCache('a', 'catalog', [a])
  app.store.saveCache('b', 'catalog', [b])
  const key = (await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'trakt', key: 'movies/1' } })).data.id
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'library', serverId: 'a', itemId: 'i' } })
  const list = async () => (await request('/api/viewing/watchlist')).data.items
  const items = await list()
  assert.deepEqual(items.find(item => item.id === key).library.sources.map(source => source.item.key), ['a:i', 'b:t'])
  assert.deepEqual(items.find(item => item.id !== key).library.sources.map(source => source.item.key), ['a:i'])
  app.store.saveCache('b', 'catalog', [b, media('b', 'other', 'Movie', { Tmdb: '12', Imdb: 'tt11' })])
  assert.equal((await list()).find(item => item.id === key).library.state, 'conflict')
})

test('连续翻页复用同范围的作品排序，改名、切服与缓存写入后重新计算', async t => {
  const { app } = await fixture(t)
  const one = media('a', 'one', 'Movie', { Tmdb: '11' }, '甲')
  const two = media('a', 'two', 'Movie', { Tmdb: '12' }, '乙')
  app.store.saveCache('a', 'catalog', [one, two])
  app.store.saveCache('b', 'catalog', [media('b', 'other', 'Movie', { Tmdb: '13' }, '丙')])
  const project = t.mock.fn(items => items)
  const page = params => app.service.library(new URLSearchParams({ pageSize: 1, server: 'a', ...params }), project)
  assert.equal(page({}).items[0].title, '甲')
  assert.equal(page({ page: '2' }).items[0].title, '乙')
  assert.equal(page({ q: '乙' }).total, 1)
  assert.equal(project.mock.callCount(), 1)
  assert.equal(page({ server: 'b' }).items[0].title, '丙')
  assert.equal(page({ server: 'all' }).total, 3)
  app.store.db.prepare("UPDATE servers SET name='改名', nsfw=1 WHERE id='a'").run()
  assert.equal(page({ server: 'all', q: '甲' }).items[0].serverName, '改名')
  assert.equal(page({}).items[0].nsfw, true)
  app.store.saveCache('a', 'catalog', [two])
  assert.equal(page({}).total, 1)
  assert.equal(page({}).items[0].title, '乙')
})

test('全服片库译名与分组共用输入，翻页不解码旧片库且实时刷新过期状态和同步进度', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { app, request } = await fixture(t)
  app.store.db.prepare('INSERT INTO trakt_metadata VALUES(?,?,?,?)').run('movies/1', '中文片名', null, Date.now())
  app.store.saveCache('a', 'catalog', [media('a', 'film', 'Movie', { Tmdb: '11' }), media('a', 'show', 'Series', { Tmdb: '22' })])
  app.store.saveCache('a', 'catalogInfo', { mode: 'seasons' })
  app.store.saveCache('a', 'seasons:show', [{ episodeCount: 9 }])
  const cache = t.mock.method(app.store, 'cache')
  const first = (await request('/api/library')).data
  assert.ok(first.items.some(item => item.title === '中文片名'))
  assert.equal(first.servers[0].datasets.catalog.stale, false)
  assert.equal(first.servers[0].episodeSync.stale, false)
  t.mock.timers.tick(8 * 86400000)
  app.service.catalogProgress.set('a', { loaded: 32 })
  const second = (await request('/api/library?page=2&pageSize=1')).data
  assert.equal(second.servers[0].datasets.catalog.stale, true)
  assert.equal(second.servers[0].episodeSync.stale, true)
  assert.equal(second.servers[0].episodeSync.total, 9)
  assert.equal(second.servers[0].catalogProgress.loaded, 32)
  assert.deepEqual(cache.mock.calls.filter(call => call.arguments[1] === 'catalog').map(call => call.arguments[0]), ['a', 'b'])
})

test('手动待看明确选中 Trakt 身份后可从未收录变为入库，解除关联保留原名、备注和置顶', async t => {
  const { app, request } = await fixture(t)
  app.store.db.prepare("UPDATE cache SET updatedAt=? WHERE kind='catalog'").run(new Date(Date.now() - 1000).toISOString())
  const entry = (await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'manual' }, title: '想看的那部', type: 'Movie' })).data
  const link = '/api/viewing/links/manual/' + entry.id
  await request('/api/viewing/watchlist/' + entry.id, 'PUT', { note: '周五', pinned: true })
  const target = { kind: 'trakt', key: 'movies/1', type: 'Movie', providerIds: { tmdb: '11', imdb: 'tt11' } }
  const first = async () => (await request('/api/viewing/watchlist')).data.items[0]
  assert.equal((await first()).library.state, 'unknown')
  assert.equal((await request(link, 'PUT', target)).status, 200)
  assert.equal((await first()).library.state, 'notFound')
  assert.equal((await first()).work.link.title, movie.title)
  app.store.saveCache('b', 'catalog', [media('b', 'film', 'Movie', { Tmdb: '11' })])
  app.service.onSnapshot({ serverId: 'b', kind: 'catalog' })
  assert.equal((await first()).library.sources[0].item.id, 'film')
  assert.equal((await request('/api/viewing/arrivals')).data.total, 1)
  assert.equal((await request(link, 'DELETE')).status, 200)
  const item = await first()
  assert.deepEqual([item.work.title, item.work.type, item.note, item.pinned, item.library.state], ['想看的那部', 'Movie', '周五', true, 'unknown'])
  await request(link, 'PUT', target)
  await request('/api/viewing/watchlist/' + entry.id, 'DELETE')
  assert.equal((await request(link)).status, 404)
  assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM viewing_links').get().n, 0)
})

test('豆瓣身份关联仅接受当前片库的明确编号，拒绝同名、错类型、编号冲突和换服旧选择', async t => {
  const { app, request } = await fixture(t)
  app.store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run('123', 'Unknown', JSON.stringify({ id: '123', title: '豆瓣记录', type: 'Unknown' }))
  const item = media('a', 'x', 'Movie', { Tmdb: '11' })
  app.store.saveCache('a', 'catalog', [item, media('a', 'y', 'Movie', {})])
  const candidate = (await request('/api/viewing/search?q=中文作品')).data.library.items[0]
  assert.equal(candidate.serverRevision, 1)
  const link = '/api/viewing/links/douban/123'
  const target = { kind: 'library', key: 'a:x', revision: 1, type: 'Movie', providerIds: { tmdb: '11' } }
  for (const wrong of [{ key: 'a:y', providerIds: {} }, { type: 'Series' }, { revision: 2 }, { providerIds: { tmdb: '12' } }]) {
    assert.equal((await request(link, 'PUT', { ...target, ...wrong })).status, 409)
  }
  app.store.saveCache('b', 'catalog', [media('b', 'conflict', 'Movie', { Tmdb: '11', Imdb: 'tt22' })])
  app.store.saveCache('a', 'catalog', [media('a', 'x', 'Movie', { Tmdb: '11', Imdb: 'tt11' })])
  assert.equal((await request(link, 'PUT', { ...target, providerIds: { tmdb: '11', imdb: 'tt11' } })).status, 409)
  app.store.saveCache('b', 'catalog', [])
  app.store.saveCache('a', 'catalog', [item])
  app.service.offline = true
  assert.equal((await request(link, 'PUT', target)).status, 200)
  assert.equal((await request(link)).data.link.providerIds.tmdb, '11')
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'douban', key: '123' } })
  const first = async () => (await request('/api/viewing/watchlist')).data.items[0]
  assert.equal((await first()).library.state, 'matched')
  assert.equal((await first()).work.type, 'Movie')
  assert.equal((await request('/api/viewing/arrivals')).data.total, 0)
  await request(link, 'DELETE')
  assert.equal((await first()).work.type, 'Unknown')
  assert.equal((await first()).library.state, 'unknown')
})
