import { randomInt } from 'node:crypto'
import { RemoteError } from './emby.js'
import { groupWorks } from './identity.js'

function filters(params) {
  const value = key => (params.get(key) || '').trim()
  const number = (key, min, max) => {
    const text = value(key)
    if (!text) return null
    const n = Number(text)
    if (!/^\d+(\.\d+)?$/.test(text) || n < min || n > max || (key !== 'minRating' && !Number.isInteger(n))) {
      throw new RemoteError('年份和时长需为正整数，片库评分需在 0 到 10 之间', 400)
    }
    return n
  }
  const type = value('type')
  const genre = value('genre')
  const available = value('available') || 'true'
  if (!['', 'Movie', 'Series'].includes(type) || !['true', 'false'].includes(available)) throw new RemoteError('选片条件无效', 400)
  const years = [number('minYear', 1800, 2200), number('maxYear', 1800, 2200)]
  const minutes = [number('minMinutes', 1, 10080), number('maxMinutes', 1, 10080)]
  const rating = number('minRating', 0, 10)
  if ([years, minutes].some(([min, max]) => min != null && max != null && min > max)) throw new RemoteError('起始年份或最短时长不能大于上限', 400)
  const inside = (n, [min, max]) => (min == null || n != null && n >= min) && (max == null || n != null && n <= max)
  return {
    available: available === 'true',
    accepts: item => (!type || item.type === type) && (!genre || item.genres.includes(genre)) &&
      inside(item.year, years) && inside(item.minutes, minutes) && (rating == null || item.rating != null && item.rating >= rating)
  }
}

export function pick(watchlist, params, snapshot) {
  const { accepts, available } = filters(params)
  const { items, total } = watchlist.list(new URLSearchParams(), { all: true, snapshot })
  const genres = new Set()
  const candidates = []
  for (const entry of items) {
    const { work, library } = entry
    const sources = library.sources.filter(({ cache }) => cache.available && !cache.stale && !cache.error && !cache.warning)
    // 各项筛选必须同时命中同一版本。无有效资源时仅使用作品本身已有的元数据。
    const variants = sources.length ? sources.map(source => source.item) : [work]
    let choice
    for (const item of variants) {
      for (const genre of item.genres || []) genres.add(genre)
      if (choice || (available && !sources.length)) continue
      const candidate = {
        id: entry.id, title: work.title, type: work.type, note: entry.note, year: item.year ?? null, genres: item.genres || [],
        rating: item.rating > 0 && item.rating <= 10 ? item.rating : null,
        minutes: item.runtimeTicks > 0 ? Math.ceil(item.runtimeTicks / 600000000) : null,
        resource: sources.length ? item : null, origin: work.origin, sourceAvailable: entry.sourceAvailable
      }
      if (accepts(candidate)) choice = candidate
    }
    if (choice) candidates.push({ type: work.type, providerIds: work.identityConflict ? {} : work.providerIds, choice })
  }
  const works = groupWorks(candidates)
  const exclude = params.get('exclude')
  const pool = works.length > 1 ? works.filter(work => !work.sources.some(item => item.choice.id === exclude)) : works
  return { choice: pool.length ? pool[randomInt(pool.length)].choice : null, count: works.length, total,
    genres: [...genres].sort((a, b) => a.localeCompare(b, 'zh-CN')) }
}
