export interface Route {
  match: (url: string, init: RequestInit) => boolean
  reply: (n: number) => { status?: number; headers?: Record<string, string>; body?: unknown }
}

export function fakeFetch(routes: Route[]) {
  const calls: { url: string; init: RequestInit }[] = []
  const counts = new Map<Route, number>()
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init })
    const route = routes.find((r) => r.match(url, init))
    if (!route) return new Response('not found', { status: 404 })
    const n = (counts.get(route) ?? 0) + 1
    counts.set(route, n)
    const r = route.reply(n)
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json', ...(r.headers ?? {}) },
    })
  }
  return { fetch, calls }
}

export const noSleep = async () => undefined
