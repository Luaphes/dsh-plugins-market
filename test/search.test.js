import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../lib/index.js'

function market(t, lookup, rows = {}) {
  const topic = { id: 1, full_name: 'demo/dsh-listed', topics: ['dsh-plugin'] }
  const snapshot = { 1: { full_name: topic.full_name }, 2: { full_name: 'demo/dsh-clock' }, ...rows }
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname
    if (path === '/search/repositories') return Response.json({ total_count: 1, items: [topic] })
    if (path.endsWith('/contents/snapshots')) return Response.json([{ name: '2026-01-08.json' }, { name: '2026-01-01.json' }])
    if (path.endsWith('2026-01-08.json')) return Response.json(snapshot)
    if (path.endsWith('2026-01-01.json')) return Response.json({})
    if (path.endsWith('README.md')) return new Response('')
    calls.push(url)
    return lookup(url)
  })
  let handler
  apply({ effect: fn => fn(), webServer: { register: route => { handler = route.handler } } })
  const search = async (q, language = '') => {
    const url = '/market-api/search?' + new URLSearchParams({ q, language })
    let result
    await handler({ url, method: 'GET', headers: { host: 'localhost' } }, {
      writeHead(status) { assert.equal(status, 200) },
      end(body) { result = JSON.parse(body) },
    })
    return result.repos.map(repo => repo.full_name)
  }
  return { calls, search }
}

const clock = {
  id: 2, full_name: 'demo/dsh-clock', html_url: 'https://github.com/demo/dsh-clock',
  topics: ['dsh-plugin'], private: false, language: 'JavaScript',
}

test('exact names outside the live window use one cached lookup without changing browse results', async t => {
  const { calls, search } = market(t, () => Response.json(clock))
  assert.deepEqual(await search(''), ['demo/dsh-listed'])
  assert.deepEqual(await search('dsh listed'), ['demo/dsh-listed'])
  assert.deepEqual(await search('clock'), [])
  assert.deepEqual(await search('my private search'), [])
  assert.deepEqual(calls, [])
  const results = await Promise.all([search('DSH Clock'), search('demo/dsh-clock')])
  assert.deepEqual(results, [['demo/dsh-clock'], ['demo/dsh-clock']])
  assert.deepEqual(await search('dsh-clock', 'Python'), [])
  assert.deepEqual(await search(''), ['demo/dsh-listed'])
  assert.deepEqual(calls, ['https://api.github.com/repos/demo/dsh-clock'])
})

test('ambiguous names require the owner and invalid paths never leave the host', async t => {
  const { calls, search } = market(t, () => Response.json(clock), {
    3: { full_name: 'other/dsh-clock' }, 4: { full_name: '../dsh-bad' },
  })
  assert.deepEqual(await search('dsh-clock'), [])
  assert.deepEqual(await search('../dsh-bad'), [])
  assert.deepEqual(calls, [])
  assert.deepEqual(await search('demo/dsh-clock'), ['demo/dsh-clock'])
})

test('unavailable, changed or ineligible repositories do not enter results', async t => {
  for (const row of [null, { id: 42 }, { full_name: 'other/dsh-clock' }, { topics: [] },
    { archived: true }, { private: true }, { disabled: true }]) {
    await t.test(JSON.stringify(row), async t => {
      const { calls, search } = market(t, () => row ? Response.json({ ...clock, ...row }) : new Response('', { status: 403 }))
      assert.deepEqual(await search('dsh-clock'), [])
      assert.deepEqual(await search('dsh-clock'), [])
      assert.equal(calls.length, 1)
    })
  }
})

test('a rate limit stops further snapshot lookups for this index', async t => {
  const { calls, search } = market(t, () => new Response('', { status: 429 }), {
    3: { full_name: 'demo/dsh-sun' },
  })
  assert.deepEqual(await search('dsh-clock'), [])
  assert.deepEqual(await search('dsh-sun'), [])
  assert.deepEqual(await search('dsh-listed'), ['demo/dsh-listed'])
  assert.equal(calls.length, 1)
})
