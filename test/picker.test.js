import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, media } from './viewing-fixture.js'

const ticks = minutes => minutes * 600000000
const movie = (server, id, provider, fields = {}) => ({
  ...media(server, id, 'Movie', { Tmdb: provider }, '电影 ' + id),
  genres: ['剧情', '悬疑'], year: 2023, rating: 7.8, runtimeTicks: ticks(90), ...fields
})
async function setup(t) {
  const { app, request } = await fixture(t)
  const list = '/api/viewing/watchlist'
  const add = async (kind, fields) => (await request(list, 'POST', kind === 'manual' ? { origin: { kind }, ...fields } : { origin: { kind, ...fields } })).data.id
  const pick = async (query = '') => (await request('/api/viewing/pick?' + query)).data
  return { app, request, add, pick }
}

test('智能选片按同一版本核对时长、年份、评分和题材，不能拼凑多服元数据或推荐过期资源', async t => {
  const { app, add, pick } = await setup(t)
  app.store.saveCache('a', 'catalog', [movie('a', 'long', '11', { runtimeTicks: ticks(150), rating: 9 })])
  app.store.saveCache('b', 'catalog', [movie('b', 'short', '11', { runtimeTicks: ticks(85), year: 2022 })])
  const id = await add('trakt', { key: 'movies/1' })
  assert.equal((await pick('maxMinutes=90&minRating=8')).count, 0)
  assert.equal((await pick('minYear=2023&maxMinutes=90')).count, 0)
  assert.equal((await pick('genre=科幻')).count, 0)
  assert.equal((await pick('type=Series')).count, 0)
  const result = await pick('available=true&genre=悬疑&type=Movie&minYear=2022&maxYear=2022&minRating=7.8&minMinutes=85&maxMinutes=85')
  assert.equal(result.count, 1)
  assert.equal(result.choice.id, id)
  assert.equal(result.choice.resource.key, 'b:short')
  assert.equal(result.choice.minutes, 85)
  assert.equal(result.choice.rating, 7.8)
  assert.equal(result.choice.year, 2022)
  assert.deepEqual(result.genres.sort(), ['剧情', '悬疑'].sort())
  app.store.db.prepare("UPDATE cache SET updatedAt='2020-01-01T00:00:00Z' WHERE kind='catalog'").run()
  assert.equal((await pick()).count, 0)
  assert.equal((await pick('available=false')).choice.resource, null)
  assert.equal((await pick('available=false&minRating=7')).count, 0)
})

test('全片单抽选跨页、同编号去重且有替代时不连抽同一作品，未关联项目可单独参与', async t => {
  const { app, request, add, pick } = await setup(t)
  app.store.saveCache('a', 'catalog', [movie('a', 'one', '11'), movie('a', 'two', '12', { runtimeTicks: null })])
  const first = await add('library', { serverId: 'a', itemId: 'one' })
  const second = await add('library', { serverId: 'a', itemId: 'two' })
  await add('trakt', { key: 'movies/1' })
  for (let i = 0; i < 13; i++) await add('manual', { type: 'Series', title: '想看的剧' + i })
  const initial = await pick()
  assert.equal(initial.total, 16)
  assert.equal(initial.count, 2)
  const next = await pick('exclude=' + initial.choice.id)
  assert.notEqual(initial.choice.resource.id, next.choice.resource.id)
  assert.ok([first, second].includes(initial.choice.id) || [first, second].includes(next.choice.id))
  assert.equal((await pick('maxMinutes=180')).count, 1)
  assert.equal((await pick('available=false&type=Series')).count, 13)
  assert.equal((await pick('available=false&type=Series&minYear=2020')).choice, null)
  assert.equal((await request('/api/viewing/watchlist')).data.total, 16)
})

test('选片无候选时给出空结果，拒绝异常范围和未授权读取', async t => {
  const { request, pick } = await setup(t)
  assert.deepEqual(await pick(), { choice: null, count: 0, total: 0, genres: [] })
  for (const bad of ['type=Episode', 'available=yes', 'minMinutes=99&maxMinutes=60', 'minRating=11', 'minYear=2.5', 'maxYear=xx', 'minYear=2025&maxYear=2023']) {
    assert.equal((await request('/api/viewing/pick?' + bad)).status, 400)
  }
  assert.equal((await request('/api/viewing/pick', 'GET', undefined, { 'x-embyscope-desktop': '' })).status, 403)
})
