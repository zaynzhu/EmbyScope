import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/server.js'
import { RateLimiter } from '../src/emby.js'
import { normalizeItem } from '../src/identity.js'
import { ViewingService } from '../src/viewing.js'

export const movie = { id: 'movie:1', type: 'movie', title: 'Original Film', traktId: '1', tmdbId: '11', imdbId: 'tt11', watchedAt: '2026-11-01T12:00:00Z' }
export const episode = { id: 'episode:3', type: 'episode', title: 'Pilot', showTitle: 'Original Show', showId: '2', showTmdbId: '22', tmdbId: '33', season: 1, episode: 2, watchedAt: '2026-11-01T12:00:00Z' }
export const media = (serverId, id, type, ids, title = '中文作品') => normalizeItem({ Id: id, Type: type, Name: title, ProviderIds: ids }, serverId)

export async function fixture(t, fetchImpl = async () => { throw new Error('不应访问远端') }) {
  const directory = mkdtempSync(join(tmpdir(), 'embyscope-viewing-'))
  const app = createApp({ dataDir: directory, scheduler: false, desktopKey: 'fixture', traktOptions: { fetchImpl, limiter: new RateLimiter(1) } })
  app.trakt.write('traktCredentials', { accountId: 'fixture-user', account: 'fixture-user' }, true)
  for (const id of ['a', 'b']) {
    app.store.db.prepare('INSERT INTO servers(id,name,url,secret,status) VALUES(?,?,?,?,?)').run(id, `来源 ${id}`, `http://${id}.invalid`, app.store.encrypt({}), 'online')
    app.store.saveCache(id, 'catalog', [])
  }
  for (const kind of ['recent', 'watched', 'playback']) app.store.db.prepare('INSERT INTO trakt_cache VALUES(?,?,?)')
    .run(kind, JSON.stringify(kind === 'playback' ? [] : [movie, episode]), new Date().toISOString())
  const viewing = new ViewingService(app.service, app.trakt)
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${app.server.address().port}`
  const headers = { 'x-embyscope-desktop': 'fixture', 'x-embyscope': '1', 'content-type': 'application/json' }
  const request = async (path, method = 'GET', body, extra = {}) => {
    const response = await fetch(origin + path, { method, headers: { ...headers, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, data: await response.json() }
  }
  t.after(async () => { await app.close(); rmSync(directory, { recursive: true, force: true }) })
  return { app, viewing, request }
}
