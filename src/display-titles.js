import { workComponents } from './identity.js'

// 每次展示读取当前名称缓存，不改源标题，也不影响资源比较所用的原始元数据。
export function titleProjection(viewing, snapshot) {
  const works = (snapshot?.works ?? viewing.works()).map(work => ({ ...work, translated: /\p{Script=Han}/u.test(work.title) }))
  if (!works.some(work => work.translated)) return value => value
  const catalog = snapshot?.items ?? viewing.service.collect(viewing.service.selected('all'), 'catalog').filter(item => ['Movie', 'Series'].includes(item.type))
  const groups = new Map()
  for (const items of workComponents([...catalog, ...works])) {
    const ids = new Map()
    for (const item of items) for (const [provider, id] of Object.entries(item.providerIds)) {
      if (!ids.has(provider)) ids.set(provider, new Set())
      ids.get(provider).add(id)
    }
    const conflict = items.some(item => item.identityConflict) || [...ids.values()].some(values => values.size > 1)
    const translated = items.filter(item => item.translated).sort((a, b) => a.key.localeCompare(b.key))[0]
    const group = { ids, title: conflict ? null : translated?.title }
    for (const item of items) for (const [provider, id] of Object.entries(item.providerIds)) groups.set(`${item.type}:${provider}:${id}`, group)
  }
  const title = item => {
    if (item.identityConflict || !['Movie', 'Series'].includes(item.type)) return null
    const ids = Object.entries(item.providerIds || {})
    const matched = new Set(ids.map(([provider, id]) => groups.get(`${item.type}:${provider}:${id}`)).filter(Boolean))
    if (matched.size !== 1) return null
    const group = [...matched][0]
    if (!group.title || ids.some(([provider, id]) => group.ids.has(provider) && !group.ids.get(provider).has(id))) return null
    return group.title
  }
  const seriesTitles = new Map(catalog.filter(item => item.type === 'Series').map(item => [item.key, title(item)]))
  const project = value => {
    if (Array.isArray(value)) return value.map(project)
    if (!value || typeof value !== 'object') return value
    const result = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, project(item)]))
    const translated = title(value)
    if (translated && typeof value.title === 'string' && !value.link) {
      result.originalTitle = value.originalTitle || value.title
      result.title = translated
    }
    if (value.type === 'Episode' && value.seriesId) {
      const translatedSeries = seriesTitles.get(`${value.serverId}:${value.seriesId}`)
      if (translatedSeries) result.seriesName = translatedSeries
    }
    return result
  }
  return project
}
