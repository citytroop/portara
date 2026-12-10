import type { JsonObject, JsonValue } from '@portara-io/core'

import { escapePointer } from '@portara-io/core'

const unescape = (s: string): string => s.replace(/~1/g, '/').replace(/~0/g, '~')

/** '' → []; '/a/b~1c' → ['a', 'b/c']. */
export function splitPointer(pointer: string): string[] {
  if (pointer === '') return []
  return pointer.slice(1).split('/').map(unescape)
}

export function joinPointer(segments: string[]): string {
  return segments.map((s) => `/${escapePointer(s)}`).join('')
}

const isIndex = (s: string): boolean => /^(0|[1-9][0-9]*)$/.test(s)

export function getAt(doc: JsonValue, pointer: string): JsonValue | undefined {
  let cur: JsonValue | undefined = doc
  for (const seg of splitPointer(pointer)) {
    if (cur === undefined || cur === null || typeof cur !== 'object') return undefined
    cur = Array.isArray(cur) ? cur[Number(seg)] : cur[seg]
  }
  return cur
}

/**
 * Write `value` at `pointer`, creating objects (or arrays, when the next
 * segment is an index or `-`) on the way. `-` appends to an array.
 */
export function setAt(doc: JsonObject, pointer: string, value: JsonValue): void {
  const segs = splitPointer(pointer)
  if (segs.length === 0) throw new Error('cannot set the document root')
  let cur: JsonValue = doc
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i] as string
    const last = i === segs.length - 1
    const next = segs[i + 1]
    const container = (): JsonValue =>
      next !== undefined && (isIndex(next) || next === '-') ? [] : {}
    if (Array.isArray(cur)) {
      const idx = seg === '-' ? cur.length : Number(seg)
      if (last) cur[idx] = value
      else {
        if (cur[idx] === undefined || cur[idx] === null || typeof cur[idx] !== 'object')
          cur[idx] = container()
        cur = cur[idx] as JsonValue
      }
    } else if (cur !== null && typeof cur === 'object') {
      if (last) cur[seg] = value
      else {
        const existing = cur[seg]
        if (existing === undefined || existing === null || typeof existing !== 'object')
          cur[seg] = container()
        cur = cur[seg] as JsonValue
      }
    } else {
      throw new Error(`cannot descend into a scalar at ${joinPointer(segs.slice(0, i))}`)
    }
  }
}

/** Remove the value at `pointer`, if any. An array item is spliced out; a missing path is a no-op. */
export function deleteAt(doc: JsonObject, pointer: string): void {
  const segs = splitPointer(pointer)
  const last = segs.pop()
  if (last === undefined) return
  const parent = getAt(doc, joinPointer(segs))
  if (Array.isArray(parent)) {
    if (isIndex(last) && Number(last) < parent.length) parent.splice(Number(last), 1)
  } else if (parent !== null && typeof parent === 'object') Reflect.deleteProperty(parent, last)
}
