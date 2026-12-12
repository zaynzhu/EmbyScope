import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, media } from './viewing-fixture.js'

const path = '/api/viewing/ratings/123'
const link = '/api/viewing/links/douban/123'
const target = { kind: 'trakt', key: 'movies/1', type: 'Movie', providerIds: { tmdb: '11', imdb: 'tt11' } }
async function setup(t, fetchImpl) {
  const { app, request } = await fixture(t, fetchImpl)
  app.douban.fetchImpl = fetchImpl
  app.store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run('123', 'Unknown',
    JSON.stringify({ id: '123', title: '同名电影', type: 'Unknown', rating: 4, personalRating: 1, averageRating: 7.2, comment: '私密内容' }))
  app.store.saveCache('a', 'catalog', [{ ...media('a', 'a', 'Movie', { Tmdb: '11' }, '同名电影'), rating: 6.1 }])
  return { app, request }
}

test('评分对照默认只读，豆瓣与 TMDB 使用独立的已核验编号和量表，离线可读，解除关联立即隐藏外部评分', async t => {
  const calls = []
  const { app, request } = await setup(t, async url => {
    calls.push(new URL(url).pathname)
    return String(url).includes('douban') ? Response.json({ id: '123', rating: { value: 8.2, max: 10, count: 12 } })
      : Response.json({ id: 11, vote_average: 7.85, vote_count: 30 })
  })
  const get = async () => (await request(path)).data
  const refresh = source => request(path, 'POST', { source })
  assert.equal((await get()).personal, 4)
  assert.equal((await get()).douban.value, 7.2)
  assert.equal((await get()).tmdb.value, null)
  assert.equal((await refresh('tmdb')).status, 409)
  await request(link, 'PUT', target)
  assert.equal((await refresh('tmdb')).status, 409)
  app.trakt.posters.configure({ tmdbToken: 'fixture.private.token' })
  assert.equal((await get()).tmdb.value, null)
  assert.deepEqual(calls, [])
  assert.equal((await refresh('douban')).data.douban.value, 8.2)
  await Promise.all([refresh('tmdb'), refresh('tmdb')])
  const saved = await get()
  assert.equal(saved.tmdb.value, 7.85)
  assert.equal(saved.tmdb.canRefresh, false)
  assert.equal(saved.link.providerIds.tmdb, '11')
  assert.doesNotMatch(JSON.stringify(saved), /私密内容|fixture|6\.1|token/)
  await refresh('tmdb')
  await refresh('douban')
  assert.deepEqual(calls, ['/rexxar/api/v2/movie/123', '/3/movie/11'])
  app.service.offline = true
  assert.equal((await refresh('tmdb')).status, 409)
  assert.equal((await get()).tmdb.value, 7.85)
  await request(link, 'DELETE')
  assert.equal((await get()).tmdb.value, null)
  assert.equal((await get()).douban.value, 8.2)
  assert.equal((await request('/api/viewing/ratings/456')).status, 404)
})

test('评分对照拒绝错误作品与量表，不把零票、缺失均分或服务端错误当成零分', async t => {
  let payload = { id: 555, rating: { value: 5, max: 10 } }
  const { app, request } = await setup(t, async () => Response.json(payload))
  const refresh = source => request(path, 'POST', { source })
  app.trakt.posters.configure({ tmdbToken: 'fixture.private.token' })
  await request(link, 'PUT', target)
  assert.equal((await refresh('tmdb')).status, 502)
  assert.equal((await refresh('douban')).status, 502)
  assert.equal((await request(path)).data.douban.value, 7.2)
  payload = { id: '123', rating: { max: 5, value: 4 } }
  assert.equal((await refresh('douban')).status, 502)
  payload = { id: 11, vote_average: 10, vote_count: 0 }
  assert.equal((await refresh('tmdb')).data.tmdb.value, null)
  assert.equal((await refresh('other')).status, 400)
  assert.equal((await request(path, 'GET', undefined, { 'x-embyscope-desktop': '' })).status, 403)
})

test('Trakt 详情取得的 TMDB 评分可按电影或整剧编号复用，更换配置后清空', async t => {
  let count = 0
  const { app, request } = await setup(t, async () => {
    count++
    return Response.json({ id: 11, title: '中文名', vote_average: 9.1, vote_count: 3 })
  })
  await request(link, 'PUT', target)
  app.trakt.posters.configure({ tmdbToken: 'fixture.private.token' })
  await request('/api/trakt/details/movies/1?refresh=true')
  const result = (await request(path)).data
  assert.equal(result.tmdb.value, 9.1)
  assert.equal(count, 1)
  app.trakt.posters.clear()
  assert.equal((await request(path)).data.tmdb.value, null)
})
