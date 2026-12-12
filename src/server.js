import { playbackSnapshot, refreshPlayback } from './playback.js'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { Store } from './store.js'
import { DoubanService } from './douban.js'
import { DoubanCollections } from './douban-collections.js'
import { TraktService } from './trakt.js'
import { episodeAudit } from './episode-audit.js'
import { Service } from './service.js'
import { EmbyClient, RateLimiter, RemoteError } from './emby.js'
import { homeSnapshot } from './home.js'
import { ViewingService } from './viewing.js'
import { TrackingService } from './tracking.js'
import { WatchlistService } from './watchlist.js'
import { todaySnapshot } from './today.js'
import { titleProjection } from './display-titles.js'
import { ArrivalService } from './arrivals.js'
import { monthlyReview } from './monthly.js'
import { annualReport, anniversaries } from './reports.js'
import { RatingService } from './ratings.js'
import { pick } from './picker.js'
import { CacheManagement } from './cache-management.js'
import { unifiedSearch } from './unified-search.js'

const deriveKey = promisify(scrypt)
const SESSION_AGE = 7 * 24 * 3600 * 1000
const STATIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '../public')
const digest = value => createHash('sha256').update(value).digest('hex')

async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  const key = await deriveKey(password, salt, 64)
  return `${salt}:${key.toString('hex')}`
}

async function readBody(request) {
  let length = 0
  const chunks = []
  for await (const chunk of request) {
    length += chunk.length
    if (length > 16384) throw new RemoteError('请求过大', 413)
    chunks.push(chunk)
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error()
    return result
  } catch { throw new RemoteError('请求格式错误', 400) }
}

export function createApp({ dataDir = process.env.DATA_DIR || './data', client, doubanOptions, traktOptions, scheduler = true, offline = false, onExitOffline, desktopKey, cacheMinutes = Number(process.env.CACHE_MINUTES) || 60, secureCookie = process.env.COOKIE_SECURE === 'true' } = {}) {
  const store = new Store(dataDir)
  const service = new Service(store, client || new EmbyClient({
    interval: Math.max(2000, Number(process.env.REQUEST_INTERVAL_MS) || 2000),
    timeout: Math.min(60000, Math.max(1000, Number(process.env.REQUEST_TIMEOUT_MS) || 12000)),
    retries: Math.min(2, Math.max(0, Number(process.env.REQUEST_RETRIES ?? 1) || 0))
  }), { cacheMinutes: Math.max(5, cacheMinutes), offline })
  // 豆瓣迁入海报和 Trakt 资料都可能访问 TMDB，同一服务按同一个队列限流。
  const limiter = traktOptions?.limiter ?? doubanOptions?.limiter ?? new RateLimiter()
  const douban = new DoubanService(store, { ...doubanOptions, limiter, offline: () => service.offline })
  const doubanCollections = new DoubanCollections(store)
  const trakt = new TraktService(store, { ...traktOptions, limiter, offline: () => service.offline })
  const viewing = new ViewingService(service, trakt)
  const tracking = new TrackingService(viewing)
  const watchlist = new WatchlistService(viewing)
  const ratings = new RatingService(watchlist, douban, trakt)
  const cache = new CacheManagement(service, douban, trakt)
  const arrivals = new ArrivalService(viewing, tracking, watchlist)
  service.onSnapshot = change => arrivals.observe(change)
  trakt.onSnapshot = () => arrivals.observe()
  arrivals.observe()
  const display = (value, snapshot) => titleProjection(viewing, snapshot)(value)
  const viewingPages = new Map([
    ['/api/viewing/today', (_, snapshot) => todaySnapshot(viewing, tracking, watchlist, snapshot)],
    ['/api/viewing/tracking', (params, snapshot) => tracking.list(params, { snapshot })],
    ['/api/viewing/search', (params, snapshot) => unifiedSearch(viewing, params, snapshot)],
    ['/api/viewing/pick', (params, snapshot) => pick(watchlist, params, snapshot)],
    ['/api/viewing/watchlist', (params, snapshot, project) => watchlist.list(params, { snapshot, project })]
  ])
  const appSettings = () => ({ ...service.settings(), canExitOffline: service.offline && typeof onExitOffline === 'function' })
  const failures = new Map()
  const cookie = (token, maxAge) => `embyscope=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secureCookie ? '; Secure' : ''}`
  const send = (response, status, data, extra = {}) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extra })
    response.end(JSON.stringify(data))
  }
  const sessionHash = request => {
    const token = (request.headers.cookie || '').match(/(?:^|;\s*)embyscope=([a-f0-9]{64})(?:;|$)/)?.[1]
    return token ? digest(token) : ''
  }
  const passwordRequired = () => !desktopKey || store.db.prepare("SELECT value FROM settings WHERE name='desktopPasswordRequired'").get()?.value === 'true'
  const authenticated = request => (desktopKey && !passwordRequired()) || !!store.db.prepare('SELECT hash FROM sessions WHERE hash=? AND expires>?').get(sessionHash(request), Date.now())
  const createSession = response => {
    const token = randomBytes(32).toString('hex')
    store.db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now())
    store.db.prepare('INSERT INTO sessions VALUES(?,?)').run(digest(token), Date.now() + SESSION_AGE)
    response.setHeader('Set-Cookie', cookie(token, SESSION_AGE / 1000))
  }
  const checkPasswordAttempt = request => {
    const ip = request.socket.remoteAddress
    const now = Date.now()
    for (const [key, entry] of failures) if (entry.until < now) failures.delete(key)
    const entry = failures.get(ip) || { count: 0, until: now + 15 * 60000 }
    if (entry.count >= 10) throw new RemoteError('尝试次数过多，请 15 分钟后重试', 429)
    entry.count++
    failures.set(ip, entry)
    return ip
  }
  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    try {
      // 桌面辅助进程额外绑定启动它的客户端；密码锁关闭时仍必须通过管道密钥和来源校验。
      if (desktopKey) {
        const provided = request.headers['x-embyscope-desktop'] || ''
        const expected = Buffer.from(desktopKey)
        const actual = Buffer.from(provided)
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || request.headers.host !== `127.0.0.1:${server.address().port}`) throw new RemoteError('桌面连接校验失败', 403)
      }
      const url = new URL(request.url, 'http://localhost')
      const path = url.pathname
      const method = request.method
      if (method === 'GET' && path === '/health') return send(response, 200, { status: 'ok' })
      if (method === 'GET' && ['/', '/index.html', '/app.js', '/styles.css', '/favicon.svg'].includes(path)) {
        const file = path === '/' ? 'index.html' : path.slice(1)
        const types = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml' }
        response.writeHead(200, { 'Content-Type': types[file.split('.').at(-1)] })
        return response.end(readFileSync(join(STATIC_DIR, file)))
      }
      if (!path.startsWith('/api/')) throw new RemoteError('页面不存在', 404)
      if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) throw new RemoteError('方法不支持', 405)
      if (method !== 'GET') {
        const origin = request.headers.origin
        let originMatches = true
        try { if (origin) originMatches = new URL(origin).host === request.headers.host } catch { originMatches = false }
        if (!originMatches || request.headers['x-embyscope'] !== '1' || !request.headers['content-type']?.startsWith('application/json')) throw new RemoteError('请求来源校验失败', 403)
      }
      if (method === 'GET' && path === '/api/auth/status') {
        return send(response, 200, { initialized: !!store.db.prepare('SELECT id FROM admin').get(), authenticated: !!authenticated(request), passwordRequired: passwordRequired() })
      }
      if (method === 'POST' && ['/api/auth/setup', '/api/auth/login'].includes(path)) {
        const ip = checkPasswordAttempt(request)
        const body = await readBody(request)
        if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 256) throw new RemoteError('管理员密码需为 12 至 256 个字符', 400)
        const admin = store.db.prepare('SELECT hash FROM admin WHERE id=1').get()
        if (path.endsWith('/setup')) {
          if (admin) throw new RemoteError('已经初始化，请登录', 409)
          const hash = await passwordHash(body.password)
          if (store.db.prepare('SELECT id FROM admin').get()) throw new RemoteError('已经初始化，请登录', 409)
          store.db.prepare('INSERT INTO admin VALUES(1,?)').run(hash)
        } else {
          if (!admin) throw new RemoteError('请先设置管理员密码', 409)
          const actual = await passwordHash(body.password, admin.hash.split(':')[0])
          if (!timingSafeEqual(Buffer.from(actual), Buffer.from(admin.hash))) throw new RemoteError('密码错误', 401)
        }
        failures.delete(ip)
        createSession(response)
        return send(response, 200, { ok: true })
      }
      if (!authenticated(request)) throw new RemoteError('请先登录', 401)
      if (method === 'PUT' && path === '/api/auth/desktop-lock') {
        if (!desktopKey) throw new RemoteError('页面不存在', 404)
        const body = await readBody(request)
        if (typeof body.enabled !== 'boolean') throw new RemoteError('密码开关参数无效', 400)
        if (body.enabled) {
          const ip = checkPasswordAttempt(request)
          if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 256) throw new RemoteError('本机密码需为 12 至 256 个字符', 400)
          const admin = store.db.prepare('SELECT hash FROM admin WHERE id=1').get()
          const hash = await passwordHash(body.password, admin?.hash.split(':')[0])
          if (admin && !timingSafeEqual(Buffer.from(hash), Buffer.from(admin.hash))) throw new RemoteError('密码错误，请输入原本的本机密码', 401)
          // 哈希计算期间配置可能已改变，不能覆盖其他请求设置的密码或锁。
          if (store.db.prepare('SELECT hash FROM admin WHERE id=1').get()?.hash !== admin?.hash || !authenticated(request)) throw new RemoteError('认证状态已改变，请重新操作', 409)
          if (!admin) store.db.prepare('INSERT INTO admin VALUES(1,?)').run(hash)
          failures.delete(ip)
        }
        store.db.prepare("INSERT INTO settings VALUES('desktopPasswordRequired', ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value").run(JSON.stringify(body.enabled))
        store.db.prepare('DELETE FROM sessions').run()
        createSession(response)
        return send(response, 200, { initialized: !!store.db.prepare('SELECT id FROM admin').get(), authenticated: true, passwordRequired: body.enabled })
      }
      if (method === 'POST' && path === '/api/auth/logout') {
        store.db.prepare('DELETE FROM sessions WHERE hash=?').run(sessionHash(request))
        response.setHeader('Set-Cookie', cookie('', 0))
        return send(response, 200, { ok: true })
      }
      const proxy = path.match(/^\/api\/servers\/([a-f0-9-]+)\/proxy$/)
      if (proxy && method === 'PUT') {
        const row = store.server(proxy[1])
        if (!row) throw new RemoteError('连接不存在', 404)
        const body = await readBody(request)
        if (!Object.hasOwn(body, 'proxyUrl')) throw new RemoteError('缺少反代地址字段', 400)
        // 独立的本地关联操作：忽略其他输入，离线时也不触发登录或同步。
        return send(response, 200, service.saveServer({ name: row.name, url: row.url, proxyUrl: body.proxyUrl }, row.id))
      }
      if (path === '/api/settings/exit-offline' && method === 'POST') {
        const body = await readBody(request)
        if (body.confirm !== true) throw new RemoteError('请确认退出离线预览', 400)
        if (typeof onExitOffline !== 'function') throw new RemoteError('此运行模式不能退出离线预览', 409)
        if (service.offline) {
          onExitOffline(store)
          service.offline = false
        }
        return send(response, 200, appSettings())
      }
      if (path === '/api/viewing/monthly' && method === 'GET') return send(response, 200, display(monthlyReview(viewing, url.searchParams)))
      if (path === '/api/viewing/yearly' && method === 'GET') return send(response, 200, annualReport(viewing, url.searchParams))
      if (path === '/api/viewing/anniversaries' && method === 'GET') return send(response, 200, anniversaries(viewing, url.searchParams))
      if (path === '/api/viewing/arrivals' && method === 'GET') {
        const list = arrivals.list(url.searchParams)
        return send(response, 200, list.total ? display(list) : list)
      }
      const arrivalTarget = path.match(/^\/api\/viewing\/arrivals\/([a-f0-9-]{36})\/target$/)
      if (arrivalTarget && method === 'GET') return send(response, 200, arrivals.target(arrivalTarget[1]))
      const arrivalItem = path.match(/^\/api\/viewing\/arrivals\/([a-f0-9-]{36})$/)
      if (arrivalItem && method === 'PUT') return send(response, 200, arrivals.markRead(arrivalItem[1]))
      if (method === 'GET' && viewingPages.has(path)) {
        const snapshot = viewing.snapshot()
        const project = titleProjection(viewing, snapshot)
        return send(response, 200, project(viewingPages.get(path)(url.searchParams, snapshot, project)))
      }
      if (path === '/api/viewing/library-item' && method === 'GET') {
        const item = service.findItem(url.searchParams.get('serverId'), url.searchParams.get('itemId'))
        const row = store.server(item.serverId)
        return send(response, 200, display({ ...item, serverName: row.name, nsfw: !!row.nsfw }))
      }
      if (path === '/api/viewing/douban-item' && method === 'GET') {
        const row = store.db.prepare('SELECT data FROM douban_items WHERE id=?').get(url.searchParams.get('id') || '')
        if (!row) throw new RemoteError('豆瓣记录已不存在', 404)
        return send(response, 200, JSON.parse(row.data))
      }
      const workLink = path.match(/^\/api\/viewing\/links\/(manual|douban)\/([a-f0-9-]{1,36})$/)
      if (workLink && ['GET', 'PUT', 'DELETE'].includes(method)) {
        const result = watchlist.link(workLink[1], workLink[2], method, method === 'PUT' ? await readBody(request) : null)
        if (method !== 'GET') arrivals.observe()
        return send(response, 200, result)
      }
      if (path === '/api/viewing/watchlist' && method === 'POST') {
        const result = watchlist.add(await readBody(request))
        arrivals.observe()
        return send(response, 200, result)
      }
      const watchlistItem = path.match(/^\/api\/viewing\/watchlist\/([a-f0-9-]{36})$/)
      if (watchlistItem && method === 'PUT') return send(response, 200, watchlist.update(watchlistItem[1], await readBody(request)))
      if (watchlistItem && method === 'DELETE') {
        const result = watchlist.remove(watchlistItem[1])
        arrivals.observe()
        return send(response, 200, result)
      }
      // 追剧选择只写本机偏好，离线时也可编辑；仍经过上方认证和同源校验。
      if (path === '/api/viewing/tracking' && method === 'PUT') {
        const result = tracking.configure(await readBody(request))
        arrivals.observe()
        return send(response, 200, result)
      }
      // 片单与待看片单一样，只修改本机偏好，离线时也可编辑。
      if (path === '/api/douban/collections' && method === 'GET') return send(response, 200, doubanCollections.list())
      const doubanCollection = path.match(/^\/api\/douban\/collections\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/)
      if (doubanCollection && method === 'PUT') return send(response, 200, doubanCollections.save(doubanCollection[1], await readBody(request)))
      if (doubanCollection && method === 'DELETE') return send(response, 200, doubanCollections.remove(doubanCollection[1], await readBody(request)))
      if (service.offline && method !== 'GET') throw new RemoteError('离线预览只读取本地缓存，请退出离线模式后修改配置或更新', 409)
      if (path === '/api/cache' && method === 'GET') return send(response, 200, cache.status())
      const cacheCategory = path.match(/^\/api\/cache\/([a-z]+)$/)
      if (cacheCategory && method === 'DELETE') return send(response, 200, cache.clear(cacheCategory[1]))
      const rating = path.match(/^\/api\/viewing\/ratings\/(\d{1,20})$/)
      if (rating && method === 'GET') return send(response, 200, ratings.get(rating[1]))
      if (rating && method === 'POST') return send(response, 200, await ratings.refresh(rating[1], (await readBody(request)).source))
      if (path === '/api/trakt/poster-settings' && method === 'PUT') return send(response, 200, trakt.posters.configure(await readBody(request)))
      if (path === '/api/trakt/home' && method === 'GET') return send(response, 200, trakt.home())
      const traktDetail = path.match(/^\/api\/trakt\/details\/(movies|shows)\/([1-9]\d{0,19})$/)
      if (traktDetail && method === 'GET') {
        let metadataError = null
        const key = `${traktDetail[1]}/${traktDetail[2]}`
        viewing.work(key)
        if (url.searchParams.get('refresh') === 'true') {
          try { await trakt.posters.metadata(traktDetail[1], traktDetail[2], true) }
          catch (error) { metadataError = error instanceof RemoteError ? error.message : '作品资料暂不可用，保留已有信息' }
        }
        return send(response, 200, display({ ...viewing.detail(key, url.searchParams), tracking: tracking.state(key), metadataError }))
      }
      const traktTitle = path.match(/^\/api\/trakt\/titles\/(movies|shows)\/([1-9]\d{0,19})$/)
      if (traktTitle && method === 'GET') {
        const metadata = await trakt.posters.metadata(traktTitle[1], traktTitle[2])
        return send(response, 200, { localizedTitle: metadata.localizedTitle })
      }
      const traktPoster = path.match(/^\/api\/trakt\/posters\/(movies|shows)\/([1-9]\d{0,19})$/)
      if (traktPoster && method === 'GET') {
        const image = await trakt.posters.get(traktPoster[1], traktPoster[2])
        response.writeHead(200, { 'Content-Type': image.mime, 'Cache-Control': 'no-store' })
        return response.end(image.buffer)
      }
      if (path === '/api/trakt/status' && method === 'GET') return send(response, 200, trakt.status())
      if (path === '/api/trakt/items' && method === 'GET') return send(response, 200, trakt.list(url.searchParams))
      if (path === '/api/trakt/settings' && method === 'PUT') return send(response, 200, trakt.configure(await readBody(request)))
      if (path === '/api/trakt/automatic-sync' && method === 'PUT') return send(response, 200, trakt.configureAutomaticSync(await readBody(request)))
      if (path === '/api/trakt/sync-if-due' && method === 'POST') return send(response, 202, trakt.startIfDue())
      if (path === '/api/trakt/connect' && method === 'POST') return send(response, 202, trakt.connect())
      if (path === '/api/trakt/sync' && method === 'POST') return send(response, 202, trakt.start())
      if (path === '/api/trakt/cancel' && method === 'POST') return send(response, 200, trakt.cancel())
      if (path === '/api/trakt/disconnect' && method === 'POST') return send(response, 200, trakt.disconnect())
      if (path === '/api/douban/status' && method === 'GET') return send(response, 200, douban.status())
      if (path === '/api/douban/items' && method === 'GET') return send(response, 200, douban.list(url.searchParams))
      if (path === '/api/douban/draw' && method === 'GET') return send(response, 200, douban.draw(url.searchParams))
      if (path === '/api/douban/settings' && method === 'PUT') return send(response, 200, douban.configure(await readBody(request)))
      if (path === '/api/douban/sync' && method === 'POST') return send(response, 202, douban.start((await readBody(request)).mode))
      if (path === '/api/douban/cancel' && method === 'POST') return send(response, 200, douban.cancel())
      if (path === '/api/douban/posters/fill' && method === 'POST') { douban.posters.start(); return send(response, 202, douban.status()) }
      if (path === '/api/douban/posters/cancel' && method === 'POST') { douban.posters.cancel(); return send(response, 200, douban.status()) }
      if (path === '/api/douban/posters/settings' && method === 'PUT') { douban.s3.configure(await readBody(request)); return send(response, 200, douban.status()) }
      const doubanPoster = path.match(/^\/api\/douban\/items\/(\d{1,20})\/poster$/)
      if (doubanPoster && method === 'GET') {
        const image = await douban.poster(doubanPoster[1], { cachedOnly: url.searchParams.get('cached') === 'true' })
        response.writeHead(200, { 'Content-Type': image.mime })
        return response.end(image.buffer)
      }
      if (path === '/api/servers' && method === 'GET') return send(response, 200, service.listServers())
      if (path === '/api/inventory' && method === 'GET') return send(response, 200, service.inventory(url.searchParams.get('server')))
      if (path === '/api/sync-history' && method === 'GET') return send(response, 200, service.history.list(service.selected(url.searchParams.get('server'))))
      if (path === '/api/settings' && method === 'GET') return send(response, 200, appSettings())
      if (path === '/api/settings' && method === 'PUT') { service.updateSettings(await readBody(request)); return send(response, 200, appSettings()) }
      if (path === '/api/servers' && method === 'POST') return send(response, 201, service.saveServer(await readBody(request)))
      const connection = path.match(/^\/api\/servers\/([a-f0-9-]+)$/)
      if (connection && method === 'PUT') return send(response, 200, service.saveServer(await readBody(request), connection[1]))
      if (connection && method === 'DELETE') {
        service.deleteServer(connection[1])
        return send(response, 200, { ok: true })
      }
      if (path === '/api/refresh' && method === 'POST') {
        const body = await readBody(request)
        for (const row of service.selected(body.server)) service.refresh(row.id, { full: body.mode === 'full' })
        return send(response, 202, { ok: true })
      }
      if (path === '/api/playback/refresh' && method === 'POST') {
        const body = await readBody(request)
        const compatibilityServers = body.compatibilityServers ?? []
        if (!Array.isArray(compatibilityServers) || compatibilityServers.length > 30 || compatibilityServers.some(id => typeof id !== 'string') ||
          (compatibilityServers.length && (typeof body.observationId !== 'string' || !body.observationId || body.observationId.length > 80))) {
          throw new RemoteError('兼容检测参数无效', 400)
        }
        await Promise.all(service.selected(body.server).map(row => refreshPlayback(service, row, {
          compatibility: compatibilityServers.includes(row.id), observationId: body.observationId
        })))
        return send(response, 200, { ok: true, ...playbackSnapshot(store, service.selected(body.server), service.offline) })
      }
      if (path === '/api/overview' && method === 'GET') return send(response, 200, display(service.overview(url.searchParams.get('server'))))
      if (path === '/api/home' && method === 'GET') return send(response, 200, display({ ...homeSnapshot(store, service.selected(url.searchParams.get('server'))), playback: playbackSnapshot(store, service.selected(url.searchParams.get('server')), service.offline) }))
      if (path === '/api/library/changes' && method === 'GET') return send(response, 200, service.changes.list(url.searchParams))
      if (path === '/api/library' && method === 'GET') return send(response, 200, service.library(url.searchParams, display))
      if (path === '/api/episode-audit' && method === 'GET') return send(response, 200, episodeAudit(service, url.searchParams))
      if (path === '/api/episode-audit/refresh' && method === 'POST') {
        if (service.stopping) throw new RemoteError('应用正在退出，未读取单集', 409)
        const { serverId, seriesId } = await readBody(request)
        if (typeof serverId !== 'string' || typeof seriesId !== 'string' || seriesId.length > 200) throw new RemoteError('请选择有效剧集', 400)
        if (service.findItem(serverId, seriesId).type !== 'Series') throw new RemoteError('请选择电视剧条目', 400)
        const attempt = store.cache(serverId, `episodeAttempt:${seriesId}`)?.data?.at || 0
        if (Date.now() - attempt <= 60000) throw new RemoteError('本剧刚刚读取过，请等待 1 分钟后重试', 409)
        service.readEpisodes(serverId, seriesId, true).catch(() => {})
        return send(response, 202, { ok: true })
      }
      const item = path.match(/^\/api\/items\/([a-f0-9-]+)\/([^/]+)(\/(?:poster|resources))?$/)
      if (item && method === 'GET') {
        let itemId
        try { itemId = decodeURIComponent(item[2]) } catch { throw new RemoteError('条目标识无效', 400) }
        if (item[3] === '/resources') return send(response, 200, await service.readResources(item[1], itemId))
        if (item[3]) {
          const image = await service.poster(item[1], itemId)
          response.writeHead(200, { 'Content-Type': image.mime })
          return response.end(image.buffer)
        }
        return send(response, 200, display(await service.readDetail(item[1], itemId, url.searchParams)))
      }
      throw new RemoteError('接口不存在', 404)
    } catch (error) {
      // 不打印请求、远端响应或异常对象，以免凭据进入日志。
      const status = error instanceof RemoteError && error.status >= 400 && error.status < 600 ? error.status : 500
      if (!response.headersSent) send(response, status, { error: error instanceof RemoteError ? error.message : '内部处理失败，请稍后重试' })
      else response.end()
    }
  })
  server.requestTimeout = 30000
  server.headersTimeout = 10000
  const timer = scheduler ? setInterval(() => service.tick(), 30000) : null
  timer?.unref()
  if (scheduler && !offline) service.tick()
  return { server, store, service, douban, trakt, async close() {
    clearInterval(timer)
    service.stopping = true
    service.client.close?.()
    await douban.close()
    await trakt.close()
    await Promise.allSettled(ratings.jobs.values())
    await new Promise(resolve => server.close(resolve))
    await service.drain()
    store.close()
  } }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  const app = createApp()
  const port = Number(process.env.PORT) || 3000
  app.server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`映览 · EmbyScope 已启动，端口 ${port}`))
  const shutdown = async () => {
    const deadline = setTimeout(() => process.exit(1), 10000)
    deadline.unref()
    await app.close()
    process.exit(0)
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
