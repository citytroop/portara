import {
  type ConnectorManifest,
  contentHashKey,
  type Cursor,
  type EngineContext,
  type JsonObject,
  type JsonValue,
  naturalKey,
  newBatchId,
  NO_CURSOR,
  type RowEnvelope,
  type SourceBatch,
  type SourceEngine,
  type SourceEngineModule,
  type StreamDescriptor,
} from '@portara-io/core'

/**
 * The reference source engine: in-memory rows, declared per stream.
 * It exists to (1) prove the contract is implementable and (2) give tests of
 * the binder, CLI and sinks a source with no I/O. Real engines copy its shape.
 */
export interface FixtureStream {
  name: string
  /** Declared natural key → naturalKey(); omitted → contentHashKey() with occurrence counter. */
  keyFields?: string[]
  /** When set, rows are ordered by this field and a `keyset` cursor is emitted; resume re-reads the boundary row (overlap). */
  cursorField?: string
  rows: JsonObject[]
}

export interface FixtureEngineConfig {
  streams: FixtureStream[]
  /** Rows per batch (default 100). */
  batchSize?: number
}

const manifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'fixture',
  kind: 'source',
  displayName: 'In-memory fixture engine',
  version: '0.0.0',
  description: 'Reference implementation of the source engine contract. Rows are declared inline.',
  configSchema: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    required: ['streams'],
    additionalProperties: false,
    properties: {
      batchSize: { type: 'integer', minimum: 1, default: 100 },
      streams: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['name', 'rows'],
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1 },
            keyFields: { type: 'array', items: { type: 'string' }, minItems: 1 },
            cursorField: { type: 'string', minLength: 1 },
            rows: { type: 'array', items: { type: 'object' } },
          },
        },
      },
    },
  },
  capabilities: { incremental: true, cursorKinds: ['keyset', 'none'], declaredSchema: false },
  examples: [
    {
      title: 'two customers keyed by id, cursor on updated_at',
      config: {
        streams: [
          {
            name: 'customers',
            keyFields: ['id'],
            cursorField: 'updated_at',
            rows: [
              { id: 1, name: 'Alice', updated_at: '2026-01-01T00:00:00Z' },
              { id: 2, name: 'Bob', updated_at: '2026-01-02T00:00:00Z' },
            ],
          },
        ],
      },
    },
  ],
}

function compare(a: JsonValue | undefined, b: JsonValue | undefined): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  const sa = a === undefined || a === null ? '' : String(a)
  const sb = b === undefined || b === null ? '' : String(b)
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

class FixtureEngine implements SourceEngine {
  constructor(
    private readonly config: FixtureEngineConfig,
    private readonly ctx: EngineContext,
  ) {}

  async discover(): Promise<StreamDescriptor[]> {
    return this.config.streams.map((s) => {
      const d: StreamDescriptor = { name: s.name, supportsIncremental: s.cursorField !== undefined }
      if (s.keyFields) d.keyFields = s.keyFields
      if (s.cursorField) d.cursorField = s.cursorField
      return d
    })
  }

  async *read(stream: StreamDescriptor, cursor?: Cursor): AsyncIterable<SourceBatch> {
    const def = this.config.streams.find((s) => s.name === stream.name)
    if (!def) throw new Error(`fixture engine has no stream "${stream.name}"`)
    const field = def.cursorField
    let rows = [...def.rows]
    if (field) {
      rows.sort((a, b) => compare(a[field], b[field]))
      if (cursor && cursor.kind === 'keyset') {
        // Overlap: re-read the boundary row; the idempotency key absorbs it.
        rows = rows.filter((r) => compare(r[field], cursor.value) >= 0)
      }
    }
    const size = this.config.batchSize ?? 100
    const seenHashes = new Map<string, number>()
    let ordinal = 0
    let seq = 0
    for (let start = 0; start < rows.length; start += size) {
      const batchId = newBatchId()
      const chunk = rows.slice(start, start + size)
      const envelopes: RowEnvelope[] = chunk.map((payload) => ({
        payload,
        meta: {
          idempotencyKey: this.keyFor(payload, def, seenHashes),
          sourceId: this.ctx.sourceId,
          streamId: stream.name,
          runId: this.ctx.runId,
          batchId,
          ordinal: ordinal++,
          extractedAt: this.ctx.now().toISOString(),
        },
      }))
      const last = chunk[chunk.length - 1]
      const batchCursor: Cursor =
        field && last ? { kind: 'keyset', value: last[field] ?? null } : NO_CURSOR
      yield { batchId, seq: seq++, streamId: stream.name, rows: envelopes, cursor: batchCursor }
    }
  }

  private keyFor(payload: JsonObject, def: FixtureStream, seen: Map<string, number>): string {
    if (def.keyFields) return naturalKey(payload, def.name, def.keyFields)
    const base = contentHashKey(payload, def.name)
    const occurrence = seen.get(base) ?? 0
    seen.set(base, occurrence + 1)
    return contentHashKey(payload, def.name, occurrence)
  }
}

export const fixtureEngine: SourceEngineModule<FixtureEngineConfig> = {
  manifest,
  create: (config, ctx) => new FixtureEngine(config, ctx),
}
