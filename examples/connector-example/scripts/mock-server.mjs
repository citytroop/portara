// A stand-in for the fictional Bookshelf API, for trying the connector by hand:
// it serves the recorded test fixtures over HTTP on this machine only.
//   node scripts/mock-server.mjs            (port 8787, or PORT=…)
// Then point a pipeline at it with `baseUrl: http://127.0.0.1:8787/v1`.
// The tests do not use this file: they feed the fixtures to the engine directly.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), 'utf8'))

const books = [...fixture('books-page-1.json').data, ...fixture('books-page-2.json').data]
const port = Number(process.env.PORT ?? 8787)

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (!/^Bearer .+/.test(req.headers.authorization ?? '')) {
    return reply(401, { error: 'missing bearer token' })
  }
  if (req.method !== 'GET' || url.pathname !== '/v1/books') {
    return reply(404, { error: `no such endpoint: ${url.pathname}` })
  }
  const since = url.searchParams.get('updated_since')
  const page = Number(url.searchParams.get('page') ?? 1)
  const perPage = Number(url.searchParams.get('per_page') ?? 100)
  const matching = books
    .filter((b) => since === null || Date.parse(b.updated_at) >= Date.parse(since))
    .sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at))
  reply(200, {
    data: matching.slice((page - 1) * perPage, page * perPage),
    meta: {
      page,
      per_page: perPage,
      total_pages: Math.max(1, Math.ceil(matching.length / perPage)),
    },
  })
}).listen(port, '127.0.0.1', () => {
  console.log(`Bookshelf mock API on http://127.0.0.1:${port}/v1`)
})
