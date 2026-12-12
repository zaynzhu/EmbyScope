import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './viewing-fixture.js'

async function setup(t) {
  const { app, request } = await fixture(t)
  const { store } = app
  const db = store.db
  const bytes = Buffer.alloc(2048, 9)
  db.prepare('INSERT INTO images VALUES(?,?,?,?,?,?)').run('a', 'm', 'tag', 'image/jpeg', bytes, Date.now())
  db.prepare('INSERT INTO trakt_posters VALUES(?,?,?,?)').run('movies/1', 'image/jpeg', bytes, Date.now())
  db.prepare('INSERT INTO trakt_metadata VALUES(?,?,?,?)').run('movies/1', '保留的片名', null, Date.now())
  for (const id of ['1', '2']) {
    const posterUrl = id === '1' ? 'https://img1.doubanio.com/cover.jpg' : null
    db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run(id, 'Movie', JSON.stringify({ id, type: 'Movie', title: '测试', comment: '保留短评', posterUrl }))
    db.prepare('INSERT INTO douban_images VALUES(?,?,?,?)').run(id, posterUrl || 's3:secret-object', 'image/jpeg', bytes)
  }
  db.prepare('INSERT INTO douban_poster_mirrors VALUES(?,?)').run('2', 'secret-object')
  store.saveCache('a', 'resources:m', { path: '私密路径' })
  store.saveCache('a', 'resourceAttempt:m', { at: 123 })
  store.saveCache('a', 'resume', [{ id: '1' }])
  await request('/api/viewing/watchlist', 'POST', { origin: { kind: 'douban', key: '1' } })
  return { app, request, db }
}

test('缓存管理统计有效载荷，按类清理并保留唯一图片、镜像记录、观影资料、连接和同步状态', async t => {
  const { request, db } = await setup(t)
  const preserved = ['servers', 'settings', 'trakt_cache', 'trakt_metadata', 'douban_items', 'douban_poster_mirrors', 'viewing_watchlist', 'viewing_arrival_baselines']
  const snapshots = () => preserved.map(table => db.prepare('SELECT * FROM ' + table).all())
  const before = snapshots()
  const { status, data } = await request('/api/cache')
  assert.equal(status, 200)
  assert.ok(data.databaseBytes > 0 && data.reusableBytes >= 0)
  const douban = data.categories.find(row => row.id === 'douban')
  assert.deepEqual([douban.count, douban.bytes, douban.removable], [2, 4096, 1])
  assert.doesNotMatch(JSON.stringify(data), /私密|secret|\.invalid|保留短评/)
  for (const key of ['douban', 'emby', 'trakt', 'resources']) {
    const result = await request('/api/cache/' + key, 'DELETE')
    assert.equal(result.status, 200)
    assert.equal(result.data.categories.find(row => row.id === key).removable, 0)
  }
  assert.equal(db.prepare('SELECT id FROM douban_images').get().id, '2')
  assert.equal(db.prepare('SELECT count(*) AS n FROM trakt_posters').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM images').get().n, 0)
  assert.deepEqual(db.prepare("SELECT kind FROM cache WHERE serverId='a' ORDER BY kind").all().map(row => row.kind), ['catalog', 'resourceAttempt:m', 'resume'])
  assert.deepEqual(snapshots(), before)
})

test('缓存清理拒绝越界、忙碌、离线、未授权和跨站操作，失败不清理', async t => {
  const { app, request, db } = await setup(t)
  app.service.images.set('pending', Promise.resolve())
  assert.equal((await request('/api/cache/emby', 'DELETE')).status, 409)
  app.service.images.clear()
  for (const key of ['catalog', 'settings', 'servers', 'all']) assert.equal((await request('/api/cache/' + key, 'DELETE')).status, 400)
  assert.equal((await request('/api/cache/emby', 'DELETE', {}, { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await request('/api/cache', 'GET', undefined, { 'x-embyscope-desktop': '' })).status, 403)
  app.service.offline = true
  assert.equal((await request('/api/cache/emby', 'DELETE')).status, 409)
  assert.equal((await request('/api/cache')).status, 200)
  assert.equal(db.prepare('SELECT count(*) AS n FROM images').get().n, 1)
})
