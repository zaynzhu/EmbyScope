import { workComponents } from './identity.js'

const paginate = (items, value) => {
  const pages = Math.max(1, Math.ceil(items.length / 6))
  const page = Math.min(pages, Math.max(1, Number.parseInt(value) || 1))
  return { items: items.slice((page - 1) * 6, page * 6), total: items.length, page, pages }
}

export function unifiedSearch(viewing, params, snapshot = viewing.snapshot()) {
  const query = (params.get('q') || '').trim().toLocaleLowerCase().slice(0, 200)
  const works = snapshot.works
  const matches = item => !!query && `${item.title} ${item.originalTitle || ''} ${item.altTitle || ''}`.toLocaleLowerCase().includes(query)
  const libraryKeys = new Set(snapshot.items.filter(matches).map(item => item.key))
  const traktKeys = new Set(works.filter(matches).map(item => item.key))
  if (query) {
    // 只在无冲突的同作品编号组件内共享片名别名；搜索结果仍按来源分别展示。
    const items = [...snapshot.items.map(item => ({ ...item, source: 'library' })), ...works.map(work => ({ ...work, source: 'trakt' }))]
    for (const component of workComponents(items)) {
      if (!component.some(matches)) continue
      const ids = new Map()
      for (const item of component) for (const [provider, value] of Object.entries(item.providerIds)) {
        if (!ids.has(provider)) ids.set(provider, new Set())
        ids.get(provider).add(value)
      }
      if (component.some(item => item.identityConflict) || [...ids.values()].some(values => values.size > 1)) continue
      for (const item of component) (item.source === 'library' ? libraryKeys : traktKeys).add(item.key)
    }
  }
  const revisions = new Map(viewing.store.servers().map(row => [row.id, row.revision]))
  const library = snapshot.items.filter(item => libraryKeys.has(item.key))
    .sort((a, b) => a.title.localeCompare(b.title, 'zh-CN') || a.key.localeCompare(b.key))
    .map(item => ({ ...item, serverRevision: revisions.get(item.serverId), cache: snapshot.servers.find(server => server.id === item.serverId).datasets.catalog }))
  const trakt = works.filter(item => traktKeys.has(item.key)).map(({ records, ...work }) => ({ ...work,
    counts: Object.fromEntries(['recent', 'watched', 'playback'].map(kind => [kind, records.filter(record => record.collection === kind).length])), updatedAt: records[0]?.snapshotAt || null
  })).sort((a, b) => a.title.localeCompare(b.title, 'zh-CN') || a.key.localeCompare(b.key))
  const douban = viewing.store.db.prepare('SELECT data FROM douban_items').all().map(row => JSON.parse(row.data)).filter(matches)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.id.localeCompare(b.id))
  return {
    query, library: paginate(library, params.get('libraryPage')), trakt: paginate(trakt, params.get('traktPage')), douban: paginate(douban, params.get('doubanPage')),
    libraryComplete: snapshot.complete, totalServers: snapshot.servers.length,
    knownServers: snapshot.servers.filter(server => server.datasets.catalog.available).length
  }
}
