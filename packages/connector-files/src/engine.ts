import type {
  ConnectorManifest,
  Cursor,
  EngineContext,
  KeyStrategy,
  SourceBatch,
  SourceEngine,
  SourceEngineModule,
  StreamDescriptor,
  ValidationResult,
} from '@portara-io/core'

import type {
  CsvConfig,
  FileSourceConfigBase,
  FlrConfig,
  JsonConfig,
  PdfConfig,
  TabularOptions,
  XlsxConfig,
  XmlConfig,
} from './config.js'
import type { FileDeps } from './files/resolve.js'
import type {
  FileReadPlan,
  FileStreamPlan,
  FormatSpec,
  HeaderSpec,
  TabularFormatBase,
} from './plan.js'

import {
  validateCsvConfig,
  validateFlrConfig,
  validateJsonConfig,
  validatePdfConfig,
  validateXlsxConfig,
  validateXmlConfig,
} from './config.js'
import { ConfigError } from './errors.js'
import { defaultFileDeps } from './files/resolve.js'
import {
  csvManifest,
  flrManifest,
  jsonManifest,
  pdfManifest,
  xlsxManifest,
  xmlManifest,
} from './manifest.js'
import { compileFieldMap } from './map/compile.js'
import { FileReader, type FileStats, zeroFileStats } from './reader.js'

/** What a profile package supplies: its manifest and how its YAML becomes a read plan. */
export interface FileProfile<C> {
  manifest: ConnectorManifest
  plan(config: C, ctx: EngineContext): Promise<FileReadPlan>
}

export interface FileSourceEngine extends SourceEngine {
  stats(): FileStats
}

export interface FileEngineModule<C> extends SourceEngineModule<C> {
  create(config: C, ctx: EngineContext): FileSourceEngine
}

/** Builds a source engine module around a profile: lazy plan, one reader, stats. */
export function createFileEngine<C>(
  profile: FileProfile<C>,
  deps: Partial<FileDeps> = {},
): FileEngineModule<C> {
  const base = defaultFileDeps()
  const d: FileDeps = { cwd: deps.cwd ?? base.cwd, glob: deps.glob ?? base.glob }
  return {
    manifest: profile.manifest,
    create(config: C, ctx: EngineContext): FileSourceEngine {
      // The plan is built once, on first use, so `create()` never throws for a
      // config problem: ConfigError surfaces from discover()/read() where the
      // CLI reports it. A failed plan is not cached.
      let reader: Promise<FileReader> | undefined
      let last: FileReader | undefined
      const once = (): Promise<FileReader> =>
        (reader ??= profile
          .plan(config, ctx)
          .then((plan) => (last = new FileReader(plan, ctx, d)))
          .catch((err: unknown) => {
            reader = undefined
            throw err
          }))
      return {
        async discover(): Promise<StreamDescriptor[]> {
          return (await once()).discover()
        },
        read(stream: StreamDescriptor, cursor?: Cursor): AsyncIterable<SourceBatch> {
          return (async function* () {
            yield* (await once()).read(stream, cursor)
          })()
        },
        stats: () => last?.getStats() ?? zeroFileStats(),
        async close() {
          await last?.close()
        },
      }
    },
  }
}

/** What a generic profile adds to the shared stream plan beyond the format. */
export interface PlanExtras {
  header?: HeaderSpec | undefined
  /** Records leave out fields that have no value (XML). */
  sparse?: boolean
}

/**
 * `options.header` as a HeaderSpec. The CLI fills in the schema default
 * `headerRow: 1`, so 1 cannot be told from "not set": only another value is
 * a conflict.
 */
function headerOf(o: TabularOptions): HeaderSpec | undefined {
  if (o.header === undefined) return undefined
  if (o.headerRow !== undefined && o.headerRow !== 1) {
    throw new ConfigError('options.header and options.headerRow cannot be combined')
  }
  return { required: o.header.required, searchRows: o.header.searchRows ?? 20 }
}

/** The stream plan every generic engine shares: key from `key.fields`, defaults from the manifest. */
export function genericStreamPlan(
  config: FileSourceConfigBase,
  ctx: EngineContext,
  format: FormatSpec,
  extra: PlanExtras = {},
): FileStreamPlan {
  if (config.key?.strategy !== undefined) {
    throw new ConfigError(
      `key strategy "${config.key.strategy}" is not implemented by the generic file engines; declare key.fields, or use a profile that owns that strategy`,
    )
  }
  const keyFields = config.key?.fields
  const key: KeyStrategy =
    keyFields !== undefined ? { kind: 'natural', fields: keyFields } : { kind: 'content-hash' }
  const descriptor: StreamDescriptor = {
    name: config.stream ?? ctx.sourceId,
    supportsIncremental: true,
  }
  if (keyFields !== undefined) descriptor.keyFields = keyFields
  const plan: FileStreamPlan = {
    descriptor,
    path: config.path,
    format,
    key,
    onError: config.onError ?? 'fail',
    maxRejects: config.maxRejects ?? 100,
    batchSize: config.batchSize ?? 1000,
    retainRaw: config.retainRaw ?? true,
    sampleRows: config.schema?.mode === 'declared' ? 0 : (config.schema?.sampleRows ?? 1000),
  }
  if (config.fields !== undefined) plan.fields = config.fields
  if (extra.header !== undefined) plan.header = extra.header
  if (extra.sparse === true) plan.sparse = true
  if (config.fieldMap !== undefined) {
    plan.mapRow = compileFieldMap(config.fieldMap, { sparse: extra.sparse ?? false })
    for (const f of keyFields ?? []) {
      if (!Object.hasOwn(config.fieldMap, f)) {
        throw new ConfigError(
          `key.fields names "${f}", which fieldMap does not output as a top-level field; with a fieldMap the key is computed over the mapped record`,
        )
      }
    }
  }
  return plan
}

function requireColumns(format: TabularFormatBase): void {
  if (format.headerRow === 0 && format.columns === undefined) {
    throw new ConfigError('options.headerRow is 0, so options.columns is required')
  }
}

export function csvProfile(): FileProfile<CsvConfig> {
  return {
    manifest: csvManifest,
    plan: async (config, ctx) => {
      const o = config.options ?? {}
      const format: FormatSpec = {
        kind: 'csv',
        encoding: o.encoding ?? 'utf-8',
        delimiter: o.delimiter ?? ',',
        quote: o.quote ?? '"',
        escape: o.escape ?? '"',
        relaxColumnCount: o.relaxColumnCount ?? false,
        headerRow: o.headerRow ?? 1,
        nullTokens: o.nullTokens ?? [''],
        ...(o.columns === undefined ? {} : { columns: o.columns }),
      }
      requireColumns(format)
      return { streams: [genericStreamPlan(config, ctx, format, { header: headerOf(o) })] }
    },
  }
}

export function xlsxProfile(): FileProfile<XlsxConfig> {
  return {
    manifest: xlsxManifest,
    plan: async (config, ctx) => {
      const o = config.options ?? {}
      const format: FormatSpec = {
        kind: 'xlsx',
        sheet: o.sheet ?? 1,
        maxSharedStringsBytes: o.maxSharedStringsBytes ?? 67_108_864,
        headerRow: o.headerRow ?? 1,
        nullTokens: o.nullTokens ?? [''],
        ...(o.columns === undefined ? {} : { columns: o.columns }),
      }
      requireColumns(format)
      return { streams: [genericStreamPlan(config, ctx, format, { header: headerOf(o) })] }
    },
  }
}

export function jsonProfile(): FileProfile<JsonConfig> {
  return {
    manifest: jsonManifest,
    plan: async (config, ctx) => {
      const o = config.options ?? {}
      const format: FormatSpec = {
        kind: 'json',
        encoding: o.encoding ?? 'utf-8',
        lines: o.lines ?? false,
        ...(o.records === undefined ? {} : { records: o.records }),
      }
      return { streams: [genericStreamPlan(config, ctx, format)] }
    },
  }
}

export function flrProfile(): FileProfile<FlrConfig> {
  return {
    manifest: flrManifest,
    plan: async (config, ctx) => {
      const o = config.options
      const names = new Set<string>()
      for (const c of o.columns) {
        if (names.has(c.name)) throw new ConfigError(`options.columns names "${c.name}" twice`)
        names.add(c.name)
      }
      const recordSeparator = o.recordSeparator ?? 'newline'
      if (recordSeparator === 'none' && o.recordLength === undefined) {
        throw new ConfigError(
          'options.recordSeparator is none, so options.recordLength is required',
        )
      }
      const format: FormatSpec = {
        kind: 'flr',
        encoding: o.encoding ?? 'utf-8',
        recordSeparator,
        skipLines: o.skipLines ?? 0,
        skipFooterLines: o.skipFooterLines ?? 0,
        columns: o.columns,
        relaxLineLength: o.relaxLineLength ?? false,
        nullTokens: o.nullTokens ?? [''],
        ...(o.recordLength === undefined ? {} : { recordLength: o.recordLength }),
        ...(o.include === undefined ? {} : { include: o.include }),
      }
      return { streams: [genericStreamPlan(config, ctx, format)] }
    },
  }
}

export function xmlProfile(): FileProfile<XmlConfig> {
  return {
    manifest: xmlManifest,
    plan: async (config, ctx) => {
      const o = config.options
      const format: FormatSpec = {
        kind: 'xml',
        records: o.records,
        arrays: o.arrays ?? [],
        nullTokens: o.nullTokens ?? [''],
        maxRecordBytes: o.maxRecordBytes ?? 16_777_216,
        ...(o.encoding === undefined ? {} : { encoding: o.encoding }),
      }
      // An XML record leaves out elements that have no value: absence is normal, not a failure.
      return { streams: [genericStreamPlan(config, ctx, format, { sparse: true })] }
    },
  }
}

/** Longest page range accepted in `options.pages`; a guard against a typo such as 1-999999999. */
const MAX_PAGE_RANGE = 10_000

/** `options.pages` as sorted 1-based page numbers; undefined = every page. */
export function parsePages(pages: string | number | undefined): number[] | undefined {
  if (pages === undefined || pages === 'all') return undefined
  const out = new Set<number>()
  for (const part of String(pages).split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim())
    const from = m === null ? 0 : Number(m[1])
    const to = m === null ? 0 : Number(m[2] ?? m[1])
    if (from < 1 || to < from || to - from > MAX_PAGE_RANGE) {
      throw new ConfigError(`options.pages: "${part.trim()}" is not a page or a range of pages`)
    }
    for (let p = from; p <= to; p++) out.add(p)
  }
  return [...out].sort((a, b) => a - b)
}

function checkPattern(pattern: string, option: string): void {
  try {
    void new RegExp(pattern, 'u')
  } catch (err) {
    throw new ConfigError(`options.${option}: ${(err as Error).message}`)
  }
}

export function pdfProfile(): FileProfile<PdfConfig> {
  return {
    manifest: pdfManifest,
    plan: async (config, ctx) => {
      const o = config.options
      const names = new Set<string>()
      const sorted = [...o.columns].sort((a, b) => a.from - b.from)
      sorted.forEach((c, i) => {
        if (names.has(c.name)) throw new ConfigError(`options.columns names "${c.name}" twice`)
        names.add(c.name)
        if (c.to <= c.from) throw new ConfigError(`options.columns: "${c.name}" needs from < to`)
        const prev = sorted[i - 1]
        if (prev !== undefined && c.from < prev.to) {
          throw new ConfigError(`options.columns: "${prev.name}" and "${c.name}" overlap`)
        }
      })
      if (o.rowAnchor !== undefined && !names.has(o.rowAnchor)) {
        throw new ConfigError(`options.rowAnchor "${o.rowAnchor}" is not a column`)
      }
      for (const p of o.ignoreLines ?? []) checkPattern(p, 'ignoreLines')
      if (o.endBefore !== undefined) checkPattern(o.endBefore, 'endBefore')
      if (o.area !== undefined && o.area.bottom <= o.area.top) {
        throw new ConfigError('options.area: bottom must be greater than top')
      }
      const pages = parsePages(o.pages)
      const format: FormatSpec = {
        kind: 'pdf',
        columns: o.columns,
        ignoreLines: o.ignoreLines ?? [],
        lineTolerance: o.lineTolerance ?? 2,
        nullTokens: o.nullTokens ?? [''],
        maxBytes: o.maxBytes ?? 67_108_864,
        ...(pages === undefined ? {} : { pages }),
        ...(o.header === undefined
          ? {}
          : { header: { required: o.header.required, repeats: o.header.repeats ?? true } }),
        ...(o.rowAnchor === undefined ? {} : { rowAnchor: o.rowAnchor }),
        ...(o.endBefore === undefined ? {} : { endBefore: o.endBefore }),
        ...(o.area === undefined ? {} : { area: o.area }),
      }
      return { streams: [genericStreamPlan(config, ctx, format)] }
    },
  }
}

export const csvEngine: FileEngineModule<CsvConfig> = createFileEngine(csvProfile())
export const xlsxEngine: FileEngineModule<XlsxConfig> = createFileEngine(xlsxProfile())
export const jsonEngine: FileEngineModule<JsonConfig> = createFileEngine(jsonProfile())
export const flrEngine: FileEngineModule<FlrConfig> = createFileEngine(flrProfile())
export const xmlEngine: FileEngineModule<XmlConfig> = createFileEngine(xmlProfile())
export const pdfEngine: FileEngineModule<PdfConfig> = createFileEngine(pdfProfile())

export type GenericFormat = 'csv' | 'xlsx' | 'json' | 'flr' | 'xml' | 'pdf'
export const GENERIC_FORMATS: GenericFormat[] = ['csv', 'xlsx', 'json', 'flr', 'xml', 'pdf']

function validated<C>(res: ValidationResult<C>): C {
  if (res.ok) return res.value
  throw new ConfigError(res.errors.map((e) => `${e.path || '/'} ${e.message}`).join('; '))
}

/**
 * The read plan the generic engine of `format` builds for `config`, after
 * validating it against that engine's schema. A profile package starts from
 * it and replaces what it owns — descriptor, mapRow, key (ADR-0003).
 */
export async function genericPlan(
  format: GenericFormat,
  config: unknown,
  ctx: EngineContext,
): Promise<FileReadPlan> {
  // async on purpose: a validation failure must reject the promise, not throw at the call.
  switch (format) {
    case 'csv':
      return csvProfile().plan(validated(validateCsvConfig(config)), ctx)
    case 'xlsx':
      return xlsxProfile().plan(validated(validateXlsxConfig(config)), ctx)
    case 'json':
      return jsonProfile().plan(validated(validateJsonConfig(config)), ctx)
    case 'flr':
      return flrProfile().plan(validated(validateFlrConfig(config)), ctx)
    case 'xml':
      return xmlProfile().plan(validated(validateXmlConfig(config)), ctx)
    case 'pdf':
      return pdfProfile().plan(validated(validatePdfConfig(config)), ctx)
  }
}
