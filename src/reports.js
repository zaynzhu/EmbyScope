import { RemoteError } from './emby.js'
import { reviewRecords } from './monthly.js'

const stars = item => Number.isInteger(item.rating) && item.rating >= 1 && item.rating <= 5 ? item.rating : 0
const byDate = (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)
const counts = () => ({ total: 0, movies: 0, series: 0, unknown: 0, months: Array(12).fill(0) })

export function annualReport(viewing, params, now = Date.now()) {
  const records = reviewRecords(viewing, params, now)
  const { today, timeZone, ignoredTraktDates, ignoredDoubanDates } = records
  const year = params.get('year') || today.slice(0, 4)
  if (!/^(?:19|20|21)\d{2}$/.test(year)) throw new RemoteError('请选择有效年份', 400)
  const years = new Set([year, today.slice(0, 4)])
  const trakt = counts()
  const douban = counts()
  const ratings = Array(6).fill(0)
  const favorites = []
  const record = (summary, type, dates) => {
    const months = new Set()
    for (const date of dates) {
      years.add(date.slice(0, 4))
      if (date.startsWith(year)) months.add(Number(date.slice(5, 7)) - 1)
    }
    if (!months.size) return false
    // 同一剧跨月观看，每月可各计一部，年度合计只计一部。
    summary.total++
    summary[type === 'Movie' ? 'movies' : type === 'Series' ? 'series' : 'unknown']++
    for (const month of months) summary.months[month]++
    return true
  }
  for (const { work, dates } of records.trakt) record(trakt, work.type, dates)
  for (const item of records.douban) {
    if (!record(douban, item.type, [item.date])) continue
    const rating = stars(item)
    ratings[rating]++
    if (rating >= 4) favorites.push({ id: item.id, title: item.title, type: item.type, date: item.date, rating })
  }
  favorites.sort((a, b) => b.rating - a.rating || byDate(a, b))
  return { year, years: [...years].sort().reverse(), timeZone, trakt, douban, ratings, favorites: favorites.slice(0, 10), ignoredTraktDates, ignoredDoubanDates }
}

export function anniversaries(viewing, params, now = Date.now()) {
  const { today, timeZone, trakt, douban, ignoredTraktDates, ignoredDoubanDates } = reviewRecords(viewing, params, now)
  const matches = date => date < today && date.slice(5) === today.slice(5)
  const items = []
  for (const { work, dates } of trakt) {
    for (const date of dates.filter(matches)) {
      items.push({ id: 'trakt:' + work.key + ':' + date, source: 'trakt', key: work.key, date, type: work.type, title: work.title })
    }
  }
  for (const item of douban) {
    if (!matches(item.date)) continue
    const comment = item.comment?.trim()
    items.push({ id: 'douban:' + item.id, source: 'douban', key: item.id, date: item.date, type: item.type, title: item.title,
      rating: stars(item) || null, comment: comment && comment !== item.intro?.trim() ? comment : null })
  }
  items.sort(byDate)
  const pages = Math.max(1, Math.ceil(items.length / 12))
  const page = Math.min(pages, Math.max(1, Number.parseInt(params.get('page')) || 1))
  return { today, timeZone, total: items.length, items: items.slice((page - 1) * 12, page * 12), page, pages, ignoredTraktDates, ignoredDoubanDates }
}
