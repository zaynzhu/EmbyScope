import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, movie, episode } from './viewing-fixture.js'

function insert(store, items) {
  const add = store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)')
  for (const item of items) add.run(item.id, item.type || 'Unknown', JSON.stringify({ title: '作品' + item.id, type: 'Unknown', ...item }))
}

test('年度报告按本地年份、月份及来源分别去重，最爱只收录四五星，未知类型与未评分独立保留', async t => {
  const { app, request } = await fixture(t)
  const recent = [
    { ...movie, watchedAt: '2023-12-31T16:00:00Z' }, { ...movie, watchedAt: '2024-02-01T00:00:00Z' },
    { ...episode, watchedAt: '2024-02-02T00:00:00Z' }, { ...episode, watchedAt: '2024-02-04T00:00:00Z' },
    { ...episode, watchedAt: '2024-02-31T00:00:00Z' }
  ]
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind IN ('recent','watched')").run(JSON.stringify(recent))
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind='playback'").run(JSON.stringify([{ ...movie, watchedAt: '2024-05-01T00:00:00Z' }]))
  insert(app.store, [
    { id: '10', type: 'Movie', rating: 4, date: '2024-12-31', comment: '不要出现在分享内容里' },
    { id: '11', type: 'Series', rating: 5, date: '2024-02-29' },
    { id: '12', rating: 2, date: '2024-01-01' },
    { id: '13', date: '2024-02-18' }, { id: '14', rating: 5, date: '2024-02-31' },
    { id: '15', rating: 5, date: '2099-12-31' }, { id: '16', rating: 1, date: '2021-10-11' }
  ])
  const response = await request('/api/viewing/yearly?year=2024&timeZone=Asia/Shanghai')
  assert.equal(response.status, 200)
  const report = response.data
  assert.equal(report.year, '2024')
  assert.ok(report.years.includes('2021'))
  assert.ok(!report.years.includes('2099'))
  assert.deepEqual(report.trakt, { movies: 1, series: 1, unknown: 0, total: 2, months: [1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] })
  assert.deepEqual(report.douban, { movies: 1, series: 1, unknown: 2, total: 4, months: [1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] })
  assert.deepEqual(report.ratings, [1, 0, 1, 0, 1, 1])
  assert.deepEqual(report.favorites.map(item => item.id), ['11', '10'])
  assert.equal(report.ignoredDoubanDates, 2)
  assert.equal(report.ignoredTraktDates, 2)
  assert.doesNotMatch(JSON.stringify(report), /不要出现在分享内容里|\.invalid|fixture-user/)
  const utc = (await request('/api/viewing/yearly?year=2023&timeZone=UTC')).data
  assert.equal(utc.trakt.months[11], 1)
  assert.equal(utc.douban.total, 0)
  assert.equal((await request('/api/viewing/yearly?year=2026-10')).status, 400)
  assert.equal((await request('/api/viewing/yearly?timeZone=nothing')).status, 400)
  assert.equal((await request('/api/viewing/yearly', 'GET', undefined, { 'x-embyscope-desktop': '' })).status, 403)
})

test('历史上的今天以本地日历对齐闰日，去重同日同作，排除今年、续播和混入简介的短评', async t => {
  const { app, viewing, request } = await fixture(t)
  const { anniversaries } = await import('../src/reports.js')
  const now = Date.parse('2024-02-28T16:00:00Z')
  const data = [{ ...movie, watchedAt: '2020-02-28T16:00:00Z' }, { ...movie, watchedAt: '2016-02-29T07:00:00Z' },
    { ...movie, watchedAt: '2024-02-28T16:00:00Z' }, { ...movie, watchedAt: '2020-02-29T16:00:00Z' }]
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind IN ('recent','watched')").run(JSON.stringify(data))
  app.store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind='playback'").run(JSON.stringify([{ ...episode, watchedAt: '2020-02-29T12:00:00Z' }]))
  insert(app.store, [
    { id: '10', date: '2020-02-29', rating: 5, comment: '看了两遍' },
    { id: '11', date: '2012-02-29', comment: ' 疑似简介 ', intro: '疑似简介' },
    { id: '12', date: '2024-02-29' }, { id: '13', date: '2023-02-28' }
  ])
  const result = anniversaries(viewing, new URLSearchParams('timeZone=Asia/Shanghai'), now)
  assert.equal(result.today, '2024-02-29')
  assert.equal(result.total, 4)
  assert.deepEqual(result.items.map(item => item.date), ['2020-02-29', '2020-02-29', '2016-02-29', '2012-02-29'])
  assert.equal(new Set(result.items.map(item => item.id)).size, 4)
  assert.equal(result.items.find(item => item.key === '10').comment, '看了两遍')
  assert.doesNotMatch(JSON.stringify(result), /疑似简介/)
  assert.equal((await request('/api/viewing/anniversaries?timeZone=UTC')).status, 200)
})

test('年度最爱封顶十部，历史回顾支持翻页，空年份不借用其他年份数据', async t => {
  const { app, viewing, request } = await fixture(t)
  const { anniversaries } = await import('../src/reports.js')
  insert(app.store, Array.from({ length: 14 }, (_, n) => ({ id: String(n + 21), rating: 5, date: '2022-11-11' })))
  const result = anniversaries(viewing, new URLSearchParams('page=99'), Date.parse('2024-11-11T10:00:00Z'))
  assert.equal(result.page, 2)
  assert.equal(result.items.length, 2)
  assert.equal((await request('/api/viewing/yearly?year=2022')).data.favorites.length, 10)
  assert.equal((await request('/api/viewing/yearly?year=2020')).data.douban.total, 0)
})

test('片单海报导出只读本机图片，缺图时不下载或访问镜像', async t => {
  const { app, request } = await fixture(t)
  insert(app.store, [{ id: '123', posterUrl: 'https://img1.doubanio.com/example.jpg' }])
  let calls = 0
  app.douban.fetchImpl = async () => { calls++; return new Response(null, { status: 403 }) }
  const missing = await request('/api/douban/items/123/poster?cached=true')
  assert.equal(calls, 0)
  assert.equal(missing.status, 404)
  app.store.db.prepare('INSERT INTO douban_images VALUES(?,?,?,?)').run('123', 'local', 'image/jpeg', Buffer.from('fixture'))
  const saved = await app.douban.poster('123', { cachedOnly: true })
  assert.equal(Buffer.from(saved.buffer).toString(), 'fixture')
  assert.equal(calls, 0)
})
