import { RemoteError } from './emby.js'

const validDay = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && value >= '1900-01-01'
}

const paginate = (items, value) => {
  const pages = Math.max(1, Math.ceil(items.length / 6))
  const page = Math.min(pages, Math.max(1, Number.parseInt(value) || 1))
  return { items: items.slice((page - 1) * 6, page * 6), total: items.length, page, pages,
    movies: items.filter(item => (item.work || item).type === 'Movie').length,
    series: items.filter(item => (item.work || item).type === 'Series').length }
}

export function monthlyReview(viewing, params, now = Date.now()) {
  const timeZone = params.get('timeZone') || 'Asia/Shanghai'
  let formatter
  try { formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }) }
  catch { throw new RemoteError('时区无效', 400) }
  const localDate = time => {
    const parts = Object.fromEntries(formatter.formatToParts(time).map(part => [part.type, part.value]))
    return `${parts.year}-${parts.month}-${parts.day}`
  }
  const today = localDate(now)
  const month = params.get('month') || today.slice(0, 7)
  if (!/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)) throw new RemoteError('请选择有效月份', 400)
  const months = new Set([today.slice(0, 7), month])
  const trakt = []
  let ignoredTraktDates = 0
  for (const { records, ...work } of viewing.works()) {
    const dates = []
    for (const record of records) {
      if (record.collection === 'playback') continue
      const time = Date.parse(record.watchedAt)
      if (!validDay(record.watchedAt?.slice(0, 10)) || !Number.isFinite(time) || time > now) { ignoredTraktDates++; continue }
      const date = localDate(time)
      months.add(date.slice(0, 7))
      if (date.startsWith(month)) dates.push(date)
    }
    // 按作品去重，不把最近历史和全部已看中重复出现的记录累加为观看次数。
    if (dates.length) trakt.push({ work, date: dates.sort().at(-1) })
  }
  let ignoredDoubanDates = 0
  const douban = viewing.store.db.prepare('SELECT data FROM douban_items').all().map(row => JSON.parse(row.data)).filter(item => {
    const date = item.date
    if (!validDay(date) || date > today) { ignoredDoubanDates++; return false }
    months.add(date.slice(0, 7))
    return date.startsWith(month)
  })
  trakt.sort((a, b) => b.date.localeCompare(a.date) || a.work.key.localeCompare(b.work.key))
  douban.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
  const snapshots = viewing.store.db.prepare('SELECT kind,updatedAt FROM trakt_cache').all()
  return {
    month, timeZone, months: [...months].sort().reverse(), trakt: paginate(trakt, params.get('traktPage')), douban: paginate(douban, params.get('doubanPage')),
    snapshots, ignoredTraktDates, ignoredDoubanDates,
    note: '仅回顾当前缓存中具有本月日期证据的作品。Trakt 全部已看通常只保留最后观看日期，最近历史仅覆盖一页；豆瓣日期是标记已看日期。两种来源分别计数，不代表完整观看次数或时长，看过单集不代表看完整剧。'
  }
}
