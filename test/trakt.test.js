import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.js'
import { RateLimiter } from '../src/emby.js'
import { TraktService } from '../src/trakt.js'
import { createApp } from '../src/server.js'

const CLIENT_ID = 'fixture-client-id-1234'
const movie = { title: '模拟电影', year: 2025, ids: { trakt: 1, tmdb: 11 } }
const show = { title: '模拟剧集', ids: { trakt: 2 } }
const episode = { title: '模拟单集', season: 1, number: 2, ids: { trakt: 3 } }
const WHEN = '2026-10-24T12:00:00.000Z'
const tokens = () => ({ access_token: 'new-private-access', refresh_token: 'new-private-refresh', created_at: Math.floor(Date.now() / 1000), expires_in: 604800, token_type: 'bearer' })
const page = (data, current = 1, totalPages = 1, count = data.length) => Response.json(data, { headers: { 'X-Pagination-Page': String(current), 'X-Pagination-Page-Count': String(totalPages), 'X-Pagination-Item-Count': String(count), 'X-Pagination-Limit': '100' } })
function defaultResponse(path) {
  if (path === '/users/settings') return Response.json({ user: { username: 'fixture-user', ids: { slug: 'fixture-user' } } })
  if (path === '/sync/history') return page([{ type: 'movie', movie, watched_at: WHEN }, { type: 'episode', episode, show, watched_at: WHEN }])
  if (path === '/sync/watched/movies') return page([{ movie, plays: 2, last_watched_at: WHEN }])
  if (path === '/sync/watched/shows') return page([{ show, seasons: [{ number: 1, episodes: [{ number: 2, plays: 1, last_watched_at: WHEN }] }] }])
  if (path === '/sync/playback') return page([{ type: 'movie', movie, paused_at: WHEN, progress: 43.5 }])
  throw new Error('未预期的模拟请求')
}
function fixture(t, handler = (url, options) => defaultResponse(url.pathname)) {
  const directory = mkdtempSync(join(tmpdir(), 'embyscope-trakt-'))
  const store = new Store(directory)
  const calls = []
  const service = new TraktService(store, { limiter: new RateLimiter(1), fetchImpl: async (url, options) => {
    calls.push({ url: new URL(url), options })
    return handler(new URL(url), options)
  } })
  service.configure({ clientId: CLIENT_ID })
  service.write('traktCredentials', { clientId: CLIENT_ID, account: 'fixture-user', accountId: 'fixture-user', accessToken: 'private-access', refreshToken: 'private-refresh', expiresAt: Date.now() + 3600000 }, true)
  t.after(async () => { await service.close(); store.close(); rmSync(directory, { recursive: true, force: true }) })
  return { store, service, calls }
}

test('Trakt 独立读取最近已看、全量已看与进度，保留单集语义且不泄露凭据', async t => {
  const { service, calls, store } = fixture(t)
  service.start()
  await service.job
  assert.equal(service.status().error, null)
  assert.deepEqual(service.status().counts, { recent: 2, watched: 2, playback: 1 })
  const watched = service.list(new URLSearchParams({ kind: 'watched', type: 'episode' }))
  assert.equal(watched.total, 1)
  assert.equal(watched.items[0].id, 'show:2:1:2')
  assert.equal(watched.items[0].traktId, null)
  assert.equal(watched.items[0].plays, 1)
  assert.equal(service.list(new URLSearchParams({ kind: 'playback' })).items[0].progress, 43.5)
  assert.ok(calls.every(call => call.url.origin === 'https://api.trakt.tv' && call.options.method === 'GET'))
  assert.equal(calls.find(call => call.url.pathname === '/sync/watched/shows').url.searchParams.get('extended'), 'progress')
  assert.doesNotMatch(JSON.stringify(service.status()), /private-access|private-refresh|fixture-client-id/)
  assert.doesNotMatch(store.db.prepare("SELECT value FROM settings WHERE name='traktCredentials'").get().value, /private-access/)
})

test('Trakt 自动同步默认关闭，开启仅保存配置，到期触发且与手动任务互斥', async t => {
  const { service, calls } = fixture(t)
  let now = Date.now()
  service.now = () => now
  assert.equal(service.status().automaticSync, false)
  service.startIfDue()
  assert.equal(service.job, null)
  assert.throws(() => service.configureAutomaticSync({ enabled: 'true' }), /布尔值/)
  service.configureAutomaticSync({ enabled: true })
  assert.equal(calls.length, 0)
  assert.equal(service.startIfDue().state, 'syncing')
  const job = service.job
  service.startIfDue()
  assert.equal(service.job, job)
  assert.throws(() => service.start(), /正在进行/)
  await job
  assert.equal(service.status().error, null)
  assert.equal(calls.length, 4)
  // 升级前的成功快照也应参与间隔判断。
  service.write('traktLastAttemptAt', null)
  now += 30 * 60 * 1000 - 1
  service.startIfDue()
  assert.equal(service.job, null)
  now++
  assert.equal(service.startIfDue().state, 'syncing')
  await service.job
  assert.equal(calls.length, 8)
  assert.equal(service.status().updatedAt, new Date(now).toISOString())
  service.start()
  service.startIfDue()
  await service.job
  assert.equal(calls.length, 12)
})

test('Trakt 自动失败保留快照与错误，重启后仍遵守尝试间隔和开关', async t => {
  let fail = false
  let now = Date.now()
  const { service, store, calls } = fixture(t, url => {
    if (fail) { now += 10000; return Response.json({}, { status: 503 }) }
    return defaultResponse(url.pathname)
  })
  service.now = () => now
  service.start(); await service.job
  const before = service.home()
  service.configureAutomaticSync({ enabled: true })
  now += 30 * 60 * 1000
  fail = true
  service.startIfDue(); await service.job
  assert.match(service.status().error, /原缓存已保留/)
  assert.deepEqual(service.home().recent, before.recent)
  assert.equal(service.status().updatedAt, before.status.updatedAt)
  assert.equal(calls.length, 5)
  assert.equal(service.read('traktLastAttemptAt'), now)
  const restarted = new TraktService(store, { now: () => now, fetchImpl: service.fetchImpl, limiter: service.limiter })
  assert.equal(restarted.status().automaticSync, true)
  restarted.startIfDue()
  assert.equal(restarted.job, null)
  assert.equal(calls.length, 5)
  // 自动冷却不妨碍用户立即手动重试。
  fail = false
  restarted.start(); await restarted.job
  assert.equal(restarted.status().error, null)
  assert.equal(calls.length, 9)
  await restarted.close()
})

test('Trakt 自动触发遵守离线、未授权、退出和持久化 Retry-After', async t => {
  const { service, store, calls } = fixture(t, () => Response.json({}, { status: 429, headers: { 'retry-after': '7200' } }))
  let now = Date.now()
  service.now = () => now
  service.configureAutomaticSync({ enabled: true })
  service.offline = () => true
  service.startIfDue()
  service.offline = () => false
  service.stopping = true
  service.startIfDue()
  service.stopping = false
  const credentials = service.credentials()
  service.write('traktCredentials', { clientId: CLIENT_ID }, true)
  service.startIfDue()
  assert.equal(service.job, null)
  assert.equal(calls.length, 0)
  service.write('traktCredentials', credentials, true)
  service.startIfDue(); await service.job
  assert.equal(calls.length, 1)
  now += 31 * 60 * 1000
  const restarted = new TraktService(store, { now: () => now, fetchImpl: service.fetchImpl, limiter: service.limiter })
  restarted.startIfDue()
  assert.equal(restarted.job, null)
  assert.match(restarted.status().error, /限流/)
  assert.equal(calls.length, 1)
  await restarted.close()
})

test('Trakt 关闭开关取消自动任务后续分页，保留旧快照且不取消手动任务', async t => {
  let blocked = false, release, reached
  let pending
  const { service, calls } = fixture(t, async url => {
    if (blocked) {
      blocked = false
      reached()
      await new Promise(resolve => { release = resolve })
    }
    return defaultResponse(url.pathname)
  })
  let now = Date.now()
  service.now = () => now
  service.start(); await service.job
  const before = service.home()
  now += 30 * 60 * 1000
  service.configureAutomaticSync({ enabled: true })
  blocked = true; pending = new Promise(resolve => { reached = resolve })
  service.startIfDue()
  await pending
  service.configureAutomaticSync({ enabled: false })
  assert.equal(service.controller.signal.aborted, true)
  release(); await service.job
  assert.equal(calls.length, 5)
  assert.deepEqual(service.home().recent, before.recent)
  assert.equal(service.status().updatedAt, before.status.updatedAt)
  service.configureAutomaticSync({ enabled: true })
  service.startIfDue()
  assert.equal(service.job, null)
  blocked = true; pending = new Promise(resolve => { reached = resolve })
  service.start()
  await pending
  service.configureAutomaticSync({ enabled: false })
  assert.equal(service.controller.signal.aborted, false)
  release(); await service.job
  assert.equal(calls.length, 9)
  assert.equal(service.status().error, null)
})

test('Trakt 任一分页失败或分页不完整，保留整份旧快照', async t => {
  let fail = false
  const { service } = fixture(t, url => fail && url.pathname === '/sync/watched/shows' ? Response.json([], { status: 200 }) : defaultResponse(url.pathname))
  service.start(); await service.job
  const before = service.list(new URLSearchParams())
  fail = true
  service.start(); await service.job
  assert.match(service.status().error, /分页信息/)
  assert.deepEqual(service.list(new URLSearchParams()), before)
})

test('Trakt 使用实际分页头，去除重复观看但保留最新一次，分页变化拒绝提交', async t => {
  let corrupt = false
  const { service, calls } = fixture(t, url => {
    if (url.pathname === '/sync/history') return page([{ type: 'movie', movie, watched_at: '2026-10-23T12:00:00Z' }, { type: 'movie', movie, watched_at: WHEN }])
    if (url.pathname === '/sync/watched/movies') {
      const current = Number(url.searchParams.get('page'))
      return page([{ movie: { ...movie, ids: { trakt: current } }, plays: 1, last_watched_at: WHEN }], current, 2, corrupt && current === 2 ? 3 : 2)
    }
    return defaultResponse(url.pathname)
  })
  service.start(); await service.job
  assert.equal(service.status().error, null)
  assert.equal(service.status().counts.recent, 1)
  assert.equal(service.list(new URLSearchParams()).items[0].watchedAt, WHEN)
  assert.ok(calls.some(call => call.url.searchParams.get('page') === '2'))
  const before = service.status().updatedAt
  corrupt = true
  service.start(); await service.job
  assert.match(service.status().error, /分页期间/)
  assert.equal(service.status().updatedAt, before)
})

test('Trakt 刷新令牌串行且加密持久化，刷新失败要求重新授权', async t => {
  let fail = false
  const { service, calls } = fixture(t, (url, options) => {
    if (url.pathname === '/oauth/token') {
      assert.equal(url.origin, 'https://auth.trakt.tv')
      assert.equal(JSON.parse(options.body).refresh_token, 'private-refresh')
      return fail ? Response.json({ error: 'invalid_grant' }, { status: 400 }) : Response.json(tokens())
    }
    assert.equal(options.headers.Authorization, 'Bearer new-private-access')
    assert.equal(service.credentials().refreshToken, 'new-private-refresh')
    return defaultResponse(url.pathname)
  })
  service.write('traktCredentials', { ...service.credentials(), expiresAt: 0 }, true)
  service.start()
  assert.throws(() => service.start(), /正在进行/)
  await service.job
  assert.equal(service.status().error, null)
  assert.equal(calls.filter(call => call.url.pathname === '/oauth/token').length, 1)
  fail = true
  service.write('traktCredentials', { ...service.credentials(), refreshToken: 'private-refresh', expiresAt: 0 }, true)
  service.start(); await service.job
  assert.equal(service.status().connected, false)
  assert.match(service.status().error, /重新连接/)
  assert.equal(service.status().counts.watched, 2)
})

test('Trakt 断开或换应用后，旧请求即使返回也不能重新写入', async t => {
  let release
  let reached
  const pending = new Promise(resolve => { reached = resolve })
  const { service } = fixture(t, async url => {
    reached()
    await new Promise(resolve => { release = resolve })
    return defaultResponse(url.pathname)
  })
  service.start()
  await pending
  service.configure({ clientId: 'different-client-id-1234' })
  release()
  await service.job
  assert.equal(service.status().connected, false)
  assert.equal(service.status().counts.recent, 0)
  assert.equal(service.status().error, null)
})

test('Trakt 限流遵守 Retry-After，HTML 防护页不误报授权失效或空数据', async t => {
  const { service, calls } = fixture(t, () => Response.json({}, { status: 429, headers: { 'retry-after': '120' } }))
  service.start(); await service.job
  assert.ok(service.retryAt > Date.now() + 110000)
  service.start(); await service.job
  assert.equal(calls.length, 1)
  const second = fixture(t, () => new Response('<html>private response</html>', { status: 403, headers: { 'content-type': 'text/html' } }))
  second.service.start(); await second.service.job
  assert.match(second.service.status().error, /网络防护/)
  assert.doesNotMatch(second.service.status().error, /private response/)
  assert.equal(second.service.status().connected, true)
})

test('Trakt 离线与只读白名单阻止外联和远端记录写入', async t => {
  const { service, calls } = fixture(t)
  service.offline = () => true
  assert.throws(() => service.start(), /离线/)
  assert.throws(() => service.connect(), /离线/)
  assert.equal(service.list(new URLSearchParams()).available, false)
  service.offline = () => false
  await assert.rejects(service.request('/sync/history', { body: { movies: [] }, signal: new AbortController().signal }), /不允许修改/)
  await assert.rejects(service.request('/scrobble/start', { signal: new AbortController().signal }), /白名单/)
  assert.equal(calls.length, 0)
})

test('Trakt 应用未识别与账号授权失效分开提示，不泄露远端错误正文', async t => {
  const { service } = fixture(t, () => Response.json({ error: 'invalid_client', error_description: 'private-client-detail' }, { status: 401 }))
  service.connect()
  await service.job
  assert.match(service.status().error, /未识别此应用 Client ID/)
  assert.doesNotMatch(service.status().error, /private-client-detail|授权失效/)
})

test('Trakt 设备码授权不暴露 device_code，成功后独立保存新令牌并同步', async t => {
  const { service } = fixture(t, url => {
    if (url.pathname === '/oauth/device/code') return Response.json({ device_code: 'private-device', user_code: 'ABC12345', verification_url: 'https://auth.trakt.tv/activate', expires_in: 600, interval: 1 })
    if (url.pathname === '/oauth/device/token') return Response.json(tokens())
    return defaultResponse(url.pathname)
  })
  service.connect()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(service.status().device.userCode, 'ABC12345')
  assert.doesNotMatch(JSON.stringify(service.status()), /private-device|private-access/)
  await service.job
  assert.equal(service.status().connected, true)
  assert.equal(service.status().device, null)
  assert.equal(service.status().counts.playback, 1)
  assert.equal(service.credentials().accessToken, 'new-private-access')
})

test('Trakt 本机 API 保留桌面密钥、写入来源校验与离线保护', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'embyscope-trakt-api-'))
  const app = createApp({ dataDir: directory, scheduler: false, desktopKey: 'fixture-key', offline: true, traktOptions: { fetchImpl: () => { throw new Error('禁止外联') } } })
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { await app.close(); rmSync(directory, { recursive: true, force: true }) })
  const url = `http://127.0.0.1:${app.server.address().port}`
  assert.equal((await fetch(`${url}/api/trakt/status`)).status, 403)
  assert.equal((await fetch(`${url}/api/trakt/titles/movies/1`)).status, 403)
  const headers = { 'x-embyscope-desktop': 'fixture-key', 'x-embyscope': '1', 'content-type': 'application/json' }
  assert.equal((await fetch(`${url}/api/trakt/status`, { headers })).status, 200)
  app.store.db.prepare('INSERT INTO trakt_cache VALUES(?,?,?)').run('recent', JSON.stringify([{ id: 'movie:1', type: 'movie', traktId: '1', title: 'Original' }]), WHEN)
  app.store.db.prepare('INSERT INTO trakt_metadata VALUES(?,?,?,?)').run('movies/1', '中文名', null, 0)
  const titleResponse = await fetch(`${url}/api/trakt/titles/movies/1`, { headers })
  assert.equal(titleResponse.status, 200)
  assert.deepEqual(await titleResponse.json(), { localizedTitle: '中文名' })
  assert.equal((await fetch(`${url}/api/trakt/connect`, { headers, method: 'POST', body: '{}' })).status, 409)
  assert.equal((await fetch(`${url}/api/trakt/connect`, { headers: { ...headers, origin: 'https://example.com' }, method: 'POST', body: '{}' })).status, 403)
  assert.equal((await fetch(`${url}/api/trakt/automatic-sync`, { method: 'PUT', body: '{"enabled":true}' })).status, 403)
  assert.equal((await fetch(`${url}/api/trakt/sync-if-due`, { headers: { ...headers, origin: 'https://example.com' }, method: 'POST', body: '{}' })).status, 403)
  assert.equal((await fetch(`${url}/api/trakt/automatic-sync`, { headers, method: 'PUT', body: '{"enabled":true}' })).status, 409)
  assert.equal((await fetch(`${url}/api/trakt/sync-if-due`, { headers, method: 'POST', body: '{}' })).status, 409)
  app.service.offline = false
  const setting = await fetch(`${url}/api/trakt/automatic-sync`, { headers, method: 'PUT', body: '{"enabled":true}' })
  assert.equal(setting.status, 200)
  assert.equal((await setting.json()).automaticSync, true)
  const skipped = await fetch(`${url}/api/trakt/sync-if-due`, { headers, method: 'POST', body: '{}' })
  assert.equal(skipped.status, 202)
  assert.equal((await skipped.json()).state, 'idle')
})

test('Trakt 首页按剧聚合但完整列表保留单集，旧快照也提供本机海报路径', async t => {
  const { service, store } = fixture(t)
  service.start(); await service.job
  const recent = JSON.parse(store.db.prepare("SELECT data FROM trakt_cache WHERE kind='recent'").get().data)
  recent.push({ ...recent.find(item => item.type === 'episode'), id: 'episode:4', episode: 3 })
  store.db.prepare("UPDATE trakt_cache SET data=? WHERE kind='recent'").run(JSON.stringify(recent))
  assert.equal(service.list(new URLSearchParams()).total, 3)
  assert.equal(service.home().recent.length, 2)
  assert.equal(service.home().recent.find(item => item.type === 'episode').posterPath, 'api/trakt/posters/shows/2')
  assert.equal(service.home().playback[0].progress, 43.5)
})

test('Trakt 旧记录精确补图，同剧去重下载、缓存离线读取，CDN 不携带授权', async t => {
  const bytes = Buffer.from('RIFF0000WEBPfixture')
  const { service, calls } = fixture(t, (url, options) => {
    if (url.pathname === '/shows/2') return Response.json({ ids: { trakt: 2 }, images: { poster: ['media.trakt.tv/images/shows/2/posters/a.jpg.webp'] } })
    if (url.hostname === 'media.trakt.tv') {
      assert.equal(options.headers.Authorization, undefined)
      assert.equal(options.redirect, 'manual')
      return new Response(bytes)
    }
    return defaultResponse(url.pathname)
  })
  service.start(); await service.job
  const [a, b] = await Promise.all([service.posters.get('shows', '2'), service.posters.get('shows', '2')])
  assert.deepEqual(a.buffer, bytes)
  assert.equal(b.mime, 'image/webp')
  assert.equal(calls.filter(call => call.url.hostname === 'media.trakt.tv').length, 1)
  const count = calls.length
  service.offline = () => true
  assert.deepEqual((await service.posters.get('shows', '2')).buffer, bytes)
  assert.equal(calls.length, count)
  await assert.rejects(service.posters.get('movies', '999'), /没有这条/)
})

test('Trakt 图片拒绝未知域名、作品错配、重定向与伪图片，失败不入图片缓存', async t => {
  let mode = 'host'
  const { service, store, calls } = fixture(t, url => {
    if (url.pathname === '/movies/1') return Response.json({ ids: { trakt: mode === 'id' ? 99 : 1 }, images: { poster: [mode === 'host' ? 'http://127.0.0.1/private' : 'media.trakt.tv/images/movies/1/poster.webp'] } })
    if (url.hostname === 'media.trakt.tv') return mode === 'redirect' ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.1' } }) : new Response('<html>invalid</html>')
    return defaultResponse(url.pathname)
  })
  service.start(); await service.job
  for (mode of ['host', 'id', 'redirect', 'format']) {
    store.db.exec('DELETE FROM trakt_posters')
    await assert.rejects(service.posters.get('movies', '1'))
    assert.equal(store.db.prepare('SELECT count(*) AS count FROM trakt_posters WHERE data IS NOT NULL').get().count, 0)
  }
  assert.ok(calls.every(call => ['api.trakt.tv', 'media.trakt.tv'].includes(call.url.hostname)))
})

test('Trakt 断开授权会取消在途补图，不能回写旧账号缓存', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { service, store } = fixture(t, async url => {
    if (url.pathname === '/movies/1') { await gate; return Response.json({ ids: { trakt: 1 }, images: { poster: [] } }) }
    return defaultResponse(url.pathname)
  })
  service.start(); await service.job
  const pending = service.posters.get('movies', '1')
  const rejected = assert.rejects(pending)
  service.disconnect()
  release()
  await rejected
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM trakt_posters').get().count, 0)
})

test('Trakt 海报支持加密 TMDB 读取令牌，按类型和 ID 获取，图片不携带凭据', async t => {
  const token = 'fixture.private.tmdbtoken'
  const { service, calls, store } = fixture(t, (url, options) => {
    if (url.hostname === 'api.themoviedb.org') {
      assert.equal(url.pathname, '/3/movie/11')
      assert.equal(options.headers.Authorization, `Bearer ${token}`)
      return Response.json({ id: 11, poster_path: '/fixture.jpg' })
    }
    if (url.hostname === 'image.tmdb.org') {
      assert.equal(options.headers.Authorization, undefined)
      assert.equal(url.pathname, '/t/p/w500/fixture.jpg')
      return new Response(Buffer.from([255, 216, 255, 1]))
    }
    return defaultResponse(url.pathname)
  })
  service.start(); await service.job
  service.posters.configure({ tmdbToken: token })
  assert.equal(service.status().posterConfigured, true)
  assert.doesNotMatch(JSON.stringify(service.home()), /private|tmdbtoken/)
  assert.doesNotMatch(store.db.prepare("SELECT value FROM settings WHERE name='traktPosterCredentials'").get().value, /tmdbtoken/)
  assert.equal((await service.posters.get('movies', '1')).mime, 'image/jpeg')
  assert.equal(calls.filter(call => call.url.hostname === 'api.themoviedb.org').length, 1)
  await assert.rejects(service.request('/movies/1', { body: {}, signal: new AbortController().signal }), /不允许修改/)
})

test('豆瓣迁入的 TMDB 海报和 Trakt 海报并发读取仍共用两秒限流', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'embyscope-tmdb-'))
  const starts = []
  const fetchImpl = async url => {
    starts.push(Date.now())
    assert.equal(new URL(url).hostname, 'image.tmdb.org')
    return new Response(Buffer.from([255, 216, 255, 1]))
  }
  const app = createApp({ dataDir, scheduler: false, doubanOptions: { fetchImpl }, traktOptions: { fetchImpl } })
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }) })
  app.trakt.posters.configure({ tmdbToken: 'fixture.private.tmdbtoken' })
  const db = app.store.db
  db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run('1', 'Movie', JSON.stringify({ posterUrl: 'https://image.tmdb.org/t/p/w500/a.jpg' }))
  db.prepare('INSERT INTO trakt_cache VALUES(?,?,?)').run('recent', JSON.stringify([{ type: 'movie', traktId: '2' }]), WHEN)
  db.prepare('INSERT INTO trakt_metadata VALUES(?,?,?,?)').run('movies/2', '模拟电影', 'https://image.tmdb.org/t/p/w500/b.jpg', Date.now())
  await Promise.all([app.douban.poster('1'), app.trakt.posters.get('movies', '2')])
  assert.equal(starts.length, 2)
  assert.ok(starts[1] - starts[0] >= 1995, '两侧请求应经过同一个限流队列')
})

test('Trakt 中文名独立于旧海报补全，同剧共用且中英文均可搜索，离线仍可展示', async t => {
  const { service, store, calls } = fixture(t, url => {
    if (url.pathname === '/shows/2') return Response.json({ ids: { trakt: 2, tmdb: 22 } })
    if (url.hostname === 'api.themoviedb.org') {
      assert.equal(url.searchParams.get('language'), 'zh-CN')
      return Response.json(url.pathname === '/3/movie/11'
        ? { id: 11, title: '中文电影', poster_path: '/movie.jpg' }
        : { id: 22, name: '中文剧集', poster_path: null })
    }
    return defaultResponse(url.pathname)
  })
  service.start(); await service.job
  service.posters.configure({ tmdbToken: 'fixture.private.token' })
  store.db.prepare('INSERT INTO trakt_posters VALUES(?,?,?,?)').run('movies/1', 'image/jpeg', Buffer.from([255, 216, 255, 1]), Date.now())
  const [movieTitle, showTitle, sameShow] = await Promise.all([
    service.posters.metadata('movies', '1'), service.posters.metadata('shows', '2'), service.posters.metadata('shows', '2')
  ])
  assert.equal(movieTitle.localizedTitle, '中文电影')
  assert.equal(showTitle.localizedTitle, '中文剧集')
  assert.deepEqual(showTitle, sameShow)
  assert.equal(calls.filter(call => call.url.hostname === 'api.themoviedb.org').length, 2)
  assert.equal(service.home().recent.find(item => item.type === 'movie').localizedTitle, '中文电影')
  for (const kind of ['recent', 'watched']) {
    assert.equal(service.list(new URLSearchParams({ kind, q: '中文剧集' })).total, 1)
    assert.equal(service.list(new URLSearchParams({ kind, q: '模拟剧集' })).total, 1)
  }
  assert.equal(service.list(new URLSearchParams({ q: '模拟电影' })).items[0].title, '模拟电影')
  const count = calls.length
  service.offline = () => true
  assert.equal((await service.posters.metadata('shows', '2')).localizedTitle, '中文剧集')
  assert.equal((await service.posters.get('movies', '1')).mime, 'image/jpeg')
  assert.equal(calls.length, count)
  await assert.rejects(service.posters.metadata('movies', '999'), /没有这条/)
})

test('Trakt 中文名与新海报共用一次详情请求，图片失败仍保留片名', async t => {
  const { service, calls } = fixture(t, url => {
    if (url.hostname === 'api.themoviedb.org') return Response.json({ id: 11, title: '中文电影', poster_path: '/fixture.jpg' })
    if (url.hostname === 'image.tmdb.org') return new Response(null, { status: 403 })
    return defaultResponse(url.pathname)
  })
  service.start(); await service.job
  service.posters.configure({ tmdbToken: 'fixture.private.token' })
  await Promise.all([service.posters.metadata('movies', '1'), assert.rejects(service.posters.get('movies', '1'), /海报暂不可用/)])
  assert.equal(calls.filter(call => call.url.hostname === 'api.themoviedb.org').length, 1)
  assert.equal(service.home().recent.find(item => item.type === 'movie').localizedTitle, '中文电影')
})

test('Trakt 无配置、无译名保留原名，缓存缺省结果，错误作品不入库', async t => {
  let wrongId = false
  const { service, store, calls } = fixture(t, url => {
    if (url.hostname === 'api.themoviedb.org') return Response.json({ id: wrongId ? 99 : 11, title: '   ', poster_path: null })
    return defaultResponse(url.pathname)
  })
  service.start(); await service.job
  const count = calls.length
  assert.equal((await service.posters.metadata('movies', '1')).localizedTitle, null)
  assert.equal(calls.length, count)
  service.posters.configure({ tmdbToken: 'fixture.private.token' })
  assert.equal((await service.posters.metadata('movies', '1')).localizedTitle, null)
  await service.posters.metadata('movies', '1')
  assert.equal(calls.length, count + 1)
  assert.equal(service.home().recent.find(item => item.type === 'movie').title, '模拟电影')
  wrongId = true
  service.now = () => Date.now() + 86400001
  await assert.rejects(service.posters.metadata('movies', '1'), /标识不符/)
  assert.equal(store.db.prepare('SELECT localizedTitle FROM trakt_metadata').get().localizedTitle, null)
})

test('Trakt 中文名请求在换配置或断开后不能回写，离线阻止新补全', async t => {
  let release
  let started
  let gate
  const { service, store } = fixture(t, async url => {
    if (url.hostname === 'api.themoviedb.org') {
      started()
      await gate
      return Response.json({ id: 11, title: '旧账号中文名', poster_path: null })
    }
    return defaultResponse(url.pathname)
  })
  service.start(); await service.job
  service.posters.configure({ tmdbToken: 'fixture.private.token' })
  for (const clear of [() => service.posters.configure({ tmdbToken: 'fixture.changed.token' }), () => service.disconnect()]) {
    gate = new Promise(resolve => { release = resolve })
    const entered = new Promise(resolve => { started = resolve })
    const pending = service.posters.metadata('movies', '1')
    const rejected = assert.rejects(pending)
    await entered
    clear()
    release()
    await rejected
    assert.equal(store.db.prepare('SELECT count(*) AS count FROM trakt_metadata').get().count, 0)
  }
  // 已断开账号不能查询旧记录。
  await assert.rejects(service.posters.metadata('movies', '1'), /没有这条/)
  store.db.prepare('INSERT INTO trakt_cache VALUES(?,?,?)').run('recent', JSON.stringify([{ type: 'movie', traktId: '1' }]), WHEN)
  service.offline = () => true
  await assert.rejects(service.posters.metadata('movies', '1'), /离线/)
})
