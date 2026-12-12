import { readFileSync, existsSync } from 'node:fs'
import { normalizeItem } from '../../src/identity.js'
import { RESOURCE_CACHE_VERSION } from '../../src/resources.js'
import { randomUUID } from 'node:crypto'
import { WatchlistService } from '../../src/watchlist.js'
import { ViewingService } from '../../src/viewing.js'

// 仅显式演示模式使用；所有来源与路径均虚构，不会连接真实服务器。
export function seedDemo(store, artwork) {
  if (store.servers().length) return
  const cover = artwork && existsSync(artwork) ? readFileSync(artwork) : null
  const spacePath = artwork?.replace('demo-cover.jpg', 'demo-space.jpg')
  const space = spacePath && existsSync(spacePath) ? readFileSync(spacePath) : cover
  const names = ['潮汐之后', '失重时刻', '山海来信', '最后一班列车', '明日花园', '长夜微光', '远山回声', '第七封信', '海岸线', '小城漫游', '雨停之前', '群星之间']
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
  const now = Date.now()
  ids.forEach((id, serverIndex) => {
    store.db.prepare('INSERT INTO servers(id,name,url,secret,status,error,nsfw) VALUES(?,?,?,?,?,?,?)')
      .run(id, serverIndex ? '云端收藏 · 演示' : '家庭影院 · 演示', `https://demo-${serverIndex}.invalid`, store.encrypt({ username: 'demo', password: 'demo' }), serverIndex ? 'offline' : 'online', serverIndex ? '模拟离线：保留上次缓存' : null, serverIndex)
    const items = Array.from({ length: 40 }, (_, index) => normalizeItem({
      Id: String(index), Name: names[index % names.length] + (index >= 12 ? ` · ${Math.floor(index / 12) + 1}` : ''),
      Type: index % 5 === 2 ? 'Series' : 'Movie', ProductionYear: 2026 - index % 4,
      Overview: index === 0 ? '一次归途，一封迟到的信。在潮汐与灯塔之间，她重新听见了生活的回声。' : '这是虚构的演示作品，用于预览海报、观看记录和跨服务器资源对照，不代表你的真实媒体数据。',
      Genres: index % 5 === 2 ? ['纪录片'] : ['剧情', '冒险'], CommunityRating: 7.1 + index % 6 * 0.3,
      ProviderIds: index === 10 ? { Tmdb: '999', Imdb: serverIndex ? 'tt222' : 'tt111' } : index === 11 ? {} : { Tmdb: String(100 + index) },
      DateCreated: new Date(now - index * 86400000).toISOString(), ImageTags: { Primary: 'demo-art' },
      RunTimeTicks: 72000000000,
      UserData: index < 8 ? { LastPlayedDate: new Date(now - (index * 25 + serverIndex * 3 + 2) * 3600000).toISOString(), PlaybackPositionTicks: index < 4 ? (28 + index * 12) * 600000000 : null } : {}
    }, id))
    items[2].title = `山海来信 第 ${serverIndex ? 2 : 1} 季`
    items[7].title = '远山回声 第二季'
    items[12].title = serverIndex ? '群星之间 第二季' : '群星之间'
    store.db.prepare('UPDATE servers SET proxyUrl=? WHERE id=?').run(`https://demo-proxy-${serverIndex}.invalid`, id)
    store.saveCache(id, 'playback', serverIndex ? null : [{ id: 'demo-session', itemId: '0', title: '潮汐之后', client: '演示客户端', device: 'Mac', state: 'playing', positionTicks: 16800000000, runtimeTicks: 72000000000 }])
    if (serverIndex) store.db.prepare("UPDATE cache SET error='模拟：此服务的播放会话接口不可用' WHERE serverId=? AND kind='playback'").run(id)
    store.saveCache(id, 'catalog', items)
    store.saveCache(id, 'views', [{ id: 'demo-library', serverId: id, name: '电影与剧集', type: 'mixed' }])
    store.saveCache(id, 'latest', items.slice(0, 12))
    store.saveCache(id, 'resume', serverIndex ? null : items.slice(0, 4))
    if (serverIndex) store.db.prepare("UPDATE cache SET error='模拟账号无权读取继续观看' WHERE serverId=? AND kind='resume'").run(id)
    for (const item of items) {
      store.saveCache(id, `resources:${item.id}`, { version: RESOURCE_CACHE_VERSION, locations: [{ path: `/演示资源/${serverIndex ? '云端' : '本地'}/${item.title}/影片.mkv`, label: '条目位置' }], hiddenRemote: false })
      if (cover) store.db.prepare('INSERT INTO images VALUES(?,?,?,?,?,?)').run(id, item.id, 'demo-art', 'image/jpeg', Number(item.id) % 2 ? space : cover, now)
    }
  })
}

export function seedViewingDemo({ store, service, trakt }) {
  const server = store.servers()[0]
  const catalog = store.cache(server.id, 'catalog')
  const items = catalog.data.slice(0, 10)
  const now = Date.now()
  const at = new Date(now).toISOString()
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
  const today = local.format(now)
  const past = String(Number(today.slice(0, 4)) - 4) + today.slice(4)
  const watchlist = new WatchlistService(new ViewingService(service, trakt))
  const movies = []
  const ids = []
  for (const [index, item] of items.entries()) {
    const id = String(900001 + index)
    const image = store.db.prepare('SELECT data FROM images WHERE serverId=? AND itemId=?').get(server.id, item.id)
    const date = index === 1 ? past : local.format(now - index * 20 * 86400000)
    const data = { id, title: item.title, type: item.type, date, rating: 5 - index % 3, averageRating: 8.4 - index / 10,
      comment: index === 1 ? '记得第一次看这部电影的夜晚。' : null }
    store.db.prepare('INSERT INTO douban_items VALUES(?,?,?)').run(id, item.type, JSON.stringify(data))
    if (image) store.db.prepare('INSERT INTO douban_images VALUES(?,?,?,?)').run(id, 'demo', 'image/jpeg', image.data)
    ids.push(id)
    if (index < 6) watchlist.add({ origin: { kind: 'library', serverId: server.id, itemId: item.id } })
    if (item.type !== 'Movie') continue
    const key = 'movies/' + id
    movies.push({ id: 'movie:' + id, type: 'movie', title: item.title, year: item.year, traktId: id, tmdbId: item.providerIds.tmdb,
      watchedAt: new Date(now - index * 13 * 86400000).toISOString(), posterPath: 'api/trakt/posters/' + key })
    if (image) store.db.prepare('INSERT INTO trakt_posters VALUES(?,?,?,?)').run(key, 'image/jpeg', image.data, now)
  }
  watchlist.add({ origin: { kind: 'manual' }, type: 'Movie', title: '潮汐之后' })
  store.db.prepare('INSERT INTO douban_collections VALUES(?,?,?,1)').run(randomUUID(), '值得再看的十部佳作', JSON.stringify(ids))
  const playback = movies.slice(0, 3).map((movie, i) => ({ ...movie, pausedAt: at, progress: 25 + i * 21 }))
  for (const [kind, data] of Object.entries({ recent: movies.slice(0, 5), watched: movies, playback })) {
    store.db.prepare('INSERT INTO trakt_cache VALUES(?,?,?)').run(kind, JSON.stringify(data), at)
  }
  const work = items[0]
  const notice = { work: { title: work.title, type: work.type, providerIds: work.providerIds }, sources: [server.name], destination: { kind: 'watchlist' } }
  store.db.prepare("INSERT INTO viewing_arrivals VALUES(?,'',?,?,NULL)").run(randomUUID(), JSON.stringify(notice), at)
  service.changes.record(server.id, { ...catalog, data: catalog.data.slice(2) })
  service.changes.record(server.id, catalog)
  service.onSnapshot()
}
