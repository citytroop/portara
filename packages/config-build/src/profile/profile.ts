import type {
  Cursor,
  JsonObject,
  JsonValue,
  ProfileField,
  ProfileStream,
  SamplesDocument,
  SourceProfile,
  StreamDescriptor,
  TextLook,
} from '@portara-io/core'

import { shapeOf } from './shape.js'

export interface ProfileStreamInput {
  descriptor: StreamDescriptor
  rows: JsonObject[]
  batchesRead: number
  cursor?: Cursor
}

export interface ProfileInput {
  sourceId: string
  type: string
  pipeline: string
  runId: string
  generatedAt: string
  sampleRows: number
  streams: ProfileStreamInput[]
}

const DISTINCT_CAP = 10_000
const MAX_DEPTH = 3
const MIN_ROWS_FOR_KEY = 20
const RARE_KEY_SHARE = 0.1

const LOOKS: { kind: TextLook; re: RegExp }[] = [
  { kind: 'date', re: /^\d{4}-\d{2}-\d{2}$/ },
  {
    kind: 'date-time',
    re: /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/,
  },
  { kind: 'decimal', re: /^-?\d+\.\d+$/ },
  { kind: 'integer', re: /^-?\d+$/ },
  { kind: 'uuid', re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i },
]

const jsonType = (v: JsonValue): string =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v
const isObject = (v: JsonValue | undefined): v is JsonObject =>
  v !== undefined && v !== null && typeof v === 'object' && !Array.isArray(v)

interface Acc {
  path: string
  parent: string | undefined
  depth: number
  types: Map<string, number>
  looks: Map<TextLook, number>
  strings: number
  nulls: number
  present: number
  distinct: Set<string>
  capped: boolean
  minLen: number
  maxLen: number
  shapes: Map<string, number>
  /** Values in read order, for the cursor check; numbers only. */
  lastNumber: number | undefined
  nonDecreasing: boolean
  allIntegers: boolean
  /** Serialized values per row index, for the pair check. */
  serialized: (string | undefined)[]
}

const newAcc = (path: string, parent: string | undefined, depth: number): Acc => ({
  path,
  parent,
  depth,
  types: new Map(),
  looks: new Map(),
  strings: 0,
  nulls: 0,
  present: 0,
  distinct: new Set(),
  capped: false,
  minLen: Infinity,
  maxLen: 0,
  shapes: new Map(),
  lastNumber: undefined,
  nonDecreasing: true,
  allIntegers: true,
  serialized: [],
})

function observe(acc: Acc, v: JsonValue, row: number): void {
  acc.present++
  const t = jsonType(v)
  acc.types.set(t, (acc.types.get(t) ?? 0) + 1)
  if (v === null) {
    acc.nulls++
    return
  }
  if (t === 'object' || t === 'array') return
  const s = JSON.stringify(v)
  // Only depth-1 scalars take part in the pair check; deeper paths keep no per-row buffer.
  if (acc.depth === 1) acc.serialized[row] = s
  if (!acc.capped) {
    acc.distinct.add(s)
    if (acc.distinct.size >= DISTINCT_CAP) acc.capped = true
  }
  const shape = shapeOf(v)
  if (shape !== undefined) acc.shapes.set(shape, (acc.shapes.get(shape) ?? 0) + 1)
  if (typeof v === 'string') {
    acc.strings++
    acc.minLen = Math.min(acc.minLen, v.length)
    acc.maxLen = Math.max(acc.maxLen, v.length)
    for (const l of LOOKS) if (l.re.test(v)) acc.looks.set(l.kind, (acc.looks.get(l.kind) ?? 0) + 1)
  } else if (typeof v === 'number') {
    if (acc.lastNumber !== undefined && v < acc.lastNumber) acc.nonDecreasing = false
    acc.lastNumber = v
    if (!Number.isInteger(v)) acc.allIntegers = false
  }
}

/** Walk one row into the accumulators; keys seen in few rows are counted as `otherKeys` later. */
function walkRow(
  accs: Map<string, Acc>,
  value: JsonObject,
  prefix: string,
  depth: number,
  row: number,
): void {
  for (const [k, v] of Object.entries(value)) {
    const path = prefix === '' ? k : `${prefix}.${k}`
    let acc = accs.get(path)
    if (acc === undefined)
      accs.set(path, (acc = newAcc(path, prefix === '' ? undefined : prefix, depth)))
    observe(acc, v, row)
    if (isObject(v) && depth < MAX_DEPTH) walkRow(accs, v, path, depth + 1, row)
  }
}

function fieldOf(acc: Acc, rows: number): ProfileField {
  const type = [...acc.types.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'null'
  const nonNull = acc.present - acc.nulls
  const looks = [...acc.looks.entries()]
    .map(([kind, n]) => ({ kind, share: n / acc.strings }))
    .filter((l) => acc.strings > 0 && l.share >= 0.5)
    .sort((a, b) => b.share - a.share)[0]
  const allNumbers = acc.types.get('number') === nonNull && nonNull > 0
  const candidateCursor =
    nonNull === rows &&
    ((looks !== undefined &&
      (looks.kind === 'date' || looks.kind === 'date-time') &&
      looks.share === 1) ||
      (allNumbers && acc.allIntegers && acc.nonDecreasing))
  // A single field is not offered as a key when its text is a measure (decimal) or a date; integers stay eligible. A pair may use any scalar.
  const measureOrDate =
    looks !== undefined &&
    looks.share === 1 &&
    (looks.kind === 'decimal' || looks.kind === 'date' || looks.kind === 'date-time')
  const candidateKey =
    rows >= MIN_ROWS_FOR_KEY &&
    acc.present === rows &&
    acc.nulls === 0 &&
    !acc.capped &&
    acc.distinct.size === rows &&
    !measureOrDate
  const shapes = [...acc.shapes.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([shape, count]) => ({ shape, count }))
  return {
    path: acc.path,
    types: Object.fromEntries(acc.types),
    type,
    ...(looks === undefined
      ? {}
      : { textLooksLike: { kind: looks.kind, share: Number(looks.share.toFixed(3)) } }),
    nulls: acc.nulls + (rows - acc.present),
    distinct: acc.distinct.size,
    distinctCapped: acc.capped,
    ...(acc.strings > 0 ? { length: { min: acc.minLen, max: acc.maxLen } } : {}),
    shapes,
    candidateKey,
    candidateCursor,
  }
}

function streamProfile(s: ProfileStreamInput): ProfileStream {
  const rows = s.rows.length
  const accs = new Map<string, Acc>()
  s.rows.forEach((r, i) => walkRow(accs, r, '', 1, i))
  let otherKeys = 0
  const kept: Acc[] = []
  const dropped = new Set<string>()
  // Parents are inserted before their children. A rare key, at any depth (a map keyed by an
  // account number is often the row itself), is counted once; its descendants are dropped uncounted.
  for (const acc of accs.values()) {
    if (acc.parent !== undefined && dropped.has(acc.parent)) dropped.add(acc.path)
    else if (acc.present < Math.max(2, Math.ceil(RARE_KEY_SHARE * rows))) {
      otherKeys++
      dropped.add(acc.path)
    } else kept.push(acc)
  }
  const fields = kept.map((a) => fieldOf(a, rows))
  const candidateKeys = fields.filter((f) => f.candidateKey).map((f) => [f.path])
  if (candidateKeys.length === 0 && rows >= MIN_ROWS_FOR_KEY) {
    const scalars = kept
      .filter(
        (a) =>
          a.depth === 1 &&
          a.present === rows &&
          a.nulls === 0 &&
          (a.types.get('string') ?? 0) +
            (a.types.get('number') ?? 0) +
            (a.types.get('boolean') ?? 0) ===
            rows,
      )
      .slice(0, 20)
    outer: for (let i = 0; i < scalars.length; i++) {
      for (let j = i + 1; j < scalars.length; j++) {
        const a = scalars[i] as Acc
        const b = scalars[j] as Acc
        const combined = new Set<string>()
        for (let r = 0; r < rows; r++) combined.add(`${a.serialized[r]}|${b.serialized[r]}`)
        if (combined.size === rows) {
          candidateKeys.push([a.path, b.path])
          break outer
        }
      }
    }
  }
  return {
    name: s.descriptor.name,
    supportsIncremental: s.descriptor.supportsIncremental,
    ...(s.cursor === undefined ? {} : { cursorKind: s.cursor.kind }),
    ...(s.descriptor.schema === undefined ? {} : { declaredSchema: s.descriptor.schema }),
    rowsSampled: rows,
    batchesRead: s.batchesRead,
    fields,
    otherKeys,
    candidateKeys,
    candidateCursors: fields.filter((f) => f.candidateCursor).map((f) => f.path),
    ...(s.descriptor.keyFields === undefined ? {} : { declaredKeyFields: s.descriptor.keyFields }),
    ...(s.descriptor.cursorField === undefined
      ? {}
      : { declaredCursorField: s.descriptor.cursorField }),
  }
}

export function buildProfile(input: ProfileInput): SourceProfile {
  return {
    profileVersion: 1,
    sourceId: input.sourceId,
    type: input.type,
    pipeline: input.pipeline,
    generatedAt: input.generatedAt,
    runId: input.runId,
    sampleRows: input.sampleRows,
    streams: input.streams.map(streamProfile),
  }
}

/** The opt-in samples file: up to `n` distinct scalar values per field path, in read order. */
export function collectSamples(input: ProfileInput, n: number): SamplesDocument {
  const streams: SamplesDocument['streams'] = {}
  for (const s of input.streams) {
    const perPath = new Map<string, JsonValue[]>()
    const walk = (value: JsonObject, prefix: string, depth: number): void => {
      for (const [k, v] of Object.entries(value)) {
        const path = prefix === '' ? k : `${prefix}.${k}`
        if (isObject(v)) {
          if (depth < MAX_DEPTH) walk(v, path, depth + 1)
          continue
        }
        if (v === null || Array.isArray(v)) continue
        let list = perPath.get(path)
        if (list === undefined) perPath.set(path, (list = []))
        if (list.length < n && !list.some((x) => x === v)) list.push(v)
      }
    }
    for (const r of s.rows) walk(r, '', 1)
    streams[s.descriptor.name] = Object.fromEntries(perPath)
  }
  return { profileVersion: 1, sourceId: input.sourceId, generatedAt: input.generatedAt, streams }
}
