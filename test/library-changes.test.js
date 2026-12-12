import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './viewing-fixture.js'
import { RemoteError } from '../src/emby.js'

const item = (Id, Name, Type = 'Movie') => ({ Id, Name, Type, ProductionYear: 2001, Overview: '私密简介', Path: '/private/secret' })

async function setup(t) {
  const { app, request } = await fixture(t)
  app.store.db.prepare('UPDATE servers SET secret=?').run(app.store.encrypt({ token: 'fixture-token', userId: 'fixture-user' }))
  const sync = async (server, items, { failed = false, full = true } = {}) => {
    app.service.client = {
      catalog: async () => ({ mode: 'recursive', items }),
      request: async (_, path) => {
        if (failed) throw new RemoteError('模拟失败', 503)
        return path.includes('/Latest') ? [] : { Items: [] }
      }
    }
    await app.service.refresh(server, { full })
  }
  const list = async (query = '') => (await request('/api/library/changes?' + query)).data
  return { app, sync, list, request }
}

test('片库变化只比较相同连接的完整校准，忽略单集、轻量更新、失败与不完整范围', async t => {
  const { app, sync, list, request } = await setup(t)
  await sync('a', [item('1', '原电影'), item('2', '移除剧', 'Series'), item('3', '单集', 'Episode')])
  await sync('b', [])
  assert.equal((await list()).total, 0)
  await sync('a', [], { full: false })
  await sync('a', [], { failed: true })
  await sync('a', [item('x', '无效范围', 'BoxSet')])
  assert.equal((await list()).total, 0)
  const updated = [item('1', '新片名'), item('4', '新剧', 'Series'), item('5', '第 1 季', 'Season')]
  await sync('a', updated)
  await sync('a', updated)
  await sync('b', [item('1', '另一个来源')])
  const all = await list()
  assert.equal(all.total, 4)
  assert.doesNotMatch(JSON.stringify(all), /secret|私密简介|fixture-token|\.invalid/)
  const a = await list('server=a')
  assert.deepEqual(a.items.map(row => row.kind).sort(), ['added', 'removed', 'renamed'])
  assert.deepEqual(a.items.map(row => row.title).sort(), ['新片名', '新剧', '移除剧'].sort())
  assert.equal((await list('kind=renamed')).items[0].previousTitle, '原电影')
  assert.equal((await list('from=2020-01-01T00:00:00Z&until=2020-01-02T00:00:00Z')).total, 0)
  const first = new Date(all.items.at(-1).observedAt)
  assert.equal((await list('from=' + first.toISOString() + '&until=' + new Date(+first + 86400000).toISOString())).total, 4)
  for (const query of ['kind=invalid', 'from=bad', 'from=2026-10-01&until=2026-09-01']) {
    assert.equal((await request('/api/library/changes?' + query)).status, 400)
  }
  app.service.invalidateAuth(app.store.server('a'), new RemoteError('失效', 401))
  assert.equal((await list()).total, 1)
  app.service.deleteServer('b')
  assert.equal((await list()).total, 0)
})

test('片库变化分页、类型变化和日志失败不会丢掉可用片库', async t => {
  const { app, sync, list } = await setup(t)
  await sync('a', [item('1', '电影')])
  const items = Array.from({ length: 26 }, (_, i) => item(String(i + 1), '剧' + i, 'Series'))
  await sync('a', items)
  const tail = await list('page=999')
  assert.equal(tail.total, 27)
  assert.equal(tail.page, 2)
  assert.equal(tail.items.length, 3)
  app.store.db.exec('DROP TABLE library_changes')
  await sync('a', [])
  assert.equal(app.store.server('a').status, 'online')
  assert.deepEqual(app.store.cache('a', 'catalog').data, [])
})
