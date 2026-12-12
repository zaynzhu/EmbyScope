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

// 月度、年度与往年同日回顾共用日期证据，不把续播、无效和未来日期计为已看。
export function reviewRecords(viewing, params, now) {
  const timeZone = params.get('timeZone') || 'Asia/Shanghai'
  let formatter
  try { formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }) }
  catch { throw new RemoteError('时区无效', 400) }
  const localDate = time => {
    const parts = Object.fromEntries(formatter.formatToParts(time).map(part => [part.type, part.value]))
    return `${parts.year}-${parts.month}-${parts.day}`
  }
  const today = localDate(now)
  const trakt = []
  let ignoredTraktDates = 0
  for (const { records, ...work } of viewing.works()) {
    const dates = new Set()
    for (const record of records) {
      if (record.collection === 'playback') continue
      const time = Date.parse(record.watchedAt)
      if (typeof record.watchedAt !== 'string' || !validDay(record.watchedAt.slice(0, 10)) || !Number.isFinite(time) || time > now) { ignoredTraktDates++; continue }
      dates.add(localDate(time))
    }
    if (dates.size) trakt.push({ work, dates: [...dates].sort() })
  }
  let ignoredDoubanDates = 0
  const douban = viewing.store.db.prepare("SELECT d.data, json_extract(l.data,'$.type') AS linkedType FROM douban_items d LEFT JOIN viewing_links l ON l.key='douban:' || d.id")
    .all().map(row => {
      const item = JSON.parse(row.data)
      if (item.type === 'Unknown' && row.linkedType) item.type = row.linkedType
      return item
    }).filter(item => {
      if (!validDay(item.date) || item.date > today) { ignoredDoubanDates++; return false }
      return true
    })
  return { today, timeZone, trakt, douban, ignoredTraktDates, ignoredDoubanDates }
}

export function monthlyReview(viewing, params, now = Date.now()) {
  const records = reviewRecords(viewing, params, now)
  const { today, timeZone, ignoredTraktDates, ignoredDoubanDates } = records
  const month = params.get('month') || today.slice(0, 7)
  if (!/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)) throw new RemoteError('请选择有效月份', 400)
  const months = new Set([today.slice(0, 7), month])
  const trakt = []
  for (const { work, dates } of records.trakt) {
    for (const date of dates) months.add(date.slice(0, 7))
    const date = dates.findLast(day => day.startsWith(month))
    if (date) trakt.push({ work, date })
  }
  const douban = records.douban.filter(item => {
    months.add(item.date.slice(0, 7))
    return item.date.startsWith(month)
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
