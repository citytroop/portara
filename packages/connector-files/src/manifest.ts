import type { ConnectorManifest, JsonSchema } from '@portara-io/core'

import { fieldMapDefs, fieldMapProperty } from './map/schema.js'
import { packageVersion } from './version.js'

const typed = (
  name: string,
  description: string,
  properties: Record<string, JsonSchema> = {},
): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  required: ['type'],
  properties: { type: { const: name, description }, ...properties },
})

const fieldSpec: JsonSchema = {
  type: 'object',
  required: ['type'],
  description: 'How one column is typed. Undeclared columns pass through unchanged.',
  oneOf: [
    typed('string', 'Keep the value as text.'),
    typed('integer', 'A JSON number; values outside ±(2^53 − 1) fail.'),
    typed('number', 'A floating-point JSON number. Never use for money.'),
    typed('decimal', 'A decimal string with a "." separator, no grouping, no exponent.', {
      decimalSeparator: {
        type: 'string',
        minLength: 1,
        maxLength: 1,
        description: 'Decimal separator in the text. Default ".".',
      },
      groupSeparator: {
        type: 'string',
        minLength: 1,
        maxLength: 1,
        description: 'Thousands separator in the text. Default none.',
      },
      locale: {
        enum: ['en', 'de', 'el', 'fr'],
        description: 'Shorthand for both separators: en (. ,), de/el (, .), fr (, space).',
      },
      scale: {
        type: 'integer',
        minimum: 0,
        maximum: 12,
        description:
          'Fixed number of decimals in the output. Required for a meaningful scale from XLSX numeric cells.',
      },
      impliedDecimals: {
        type: 'integer',
        minimum: 0,
        maximum: 12,
        description:
          'The text is digits only (optional leading sign) and its last n digits are decimals: 000000012345 with 2 is 123.45. Text with a separator fails.',
      },
    }),
    typed('boolean', 'A JSON boolean.', {
      trueTokens: {
        type: 'array',
        items: { type: 'string' },
        description: 'Values read as true. Default true, yes, y, 1.',
      },
      falseTokens: {
        type: 'array',
        items: { type: 'string' },
        description: 'Values read as false. Default false, no, n, 0.',
      },
    }),
    typed('date', 'A yyyy-MM-dd string.', {
      pattern: {
        type: 'string',
        description:
          'Tokens yyyy yy MM M MMM dd d. Default yyyy-MM-dd. XLSX date cells need no pattern.',
      },
    }),
    typed('datetime', 'An ISO-8601 UTC string.', {
      pattern: {
        type: 'string',
        description:
          'Tokens yyyy yy MM M MMM dd d HH mm ss SSS. Default ISO-8601. XLSX date cells need no pattern.',
      },
      timezone: {
        type: 'string',
        description: 'IANA zone applied when the text carries no offset. Default UTC.',
      },
    }),
  ],
}

const tabularOptions: Record<string, JsonSchema> = {
  headerRow: {
    type: 'integer',
    minimum: 0,
    default: 1,
    description:
      '1-based row of the column names; rows above it are ignored. 0 = no header, then `columns` is required.',
  },
  header: {
    type: 'object',
    additionalProperties: false,
    required: ['required'],
    description:
      'Locate the header by content instead of headerRow: the first row, within searchRows, that holds every required name. For a layout with a title block. Cannot be combined with a headerRow other than 1.',
    properties: {
      required: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        minItems: 1,
        description: 'Column names the header row must hold.',
        'x-portara': { ask: 'columns' },
      },
      searchRows: {
        type: 'integer',
        minimum: 1,
        default: 20,
        description: 'Rows searched from the top of the file.',
      },
    },
  },
  columns: {
    type: 'array',
    items: { type: 'string', minLength: 1 },
    minItems: 1,
    description: 'Column names when there is no header, or to override the header.',
  },
  nullTokens: {
    type: 'array',
    items: { type: 'string' },
    default: [''],
    description: 'Cell values read as null. Default [""].',
  },
}

const base = (options: JsonSchema, required: string[] = ['path']): JsonSchema => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required,
  additionalProperties: false,
  $defs: fieldMapDefs,
  properties: {
    path: {
      type: 'string',
      minLength: 1,
      description:
        'A file path or glob, relative to the working directory. Matches are read in name order.',
    },
    stream: { type: 'string', minLength: 1, description: 'Stream name. Default: the source id.' },
    options,
    fields: {
      type: 'object',
      additionalProperties: fieldSpec,
      description: 'Per-column types. Only declare the columns whose type matters.',
    },
    fieldMap: fieldMapProperty,
    onError: {
      enum: ['fail', 'reject'],
      default: 'fail',
      description:
        'fail: the first unparseable row stops the run. reject: bad rows go to .portara/rejects/<runId>/<stream>.ndjson.',
    },
    maxRejects: {
      type: 'integer',
      minimum: 0,
      default: 100,
      description: 'With onError: reject, the run fails once more rows than this are rejected.',
    },
    batchSize: { type: 'integer', minimum: 1, default: 1000, description: 'Rows per batch.' },
    retainRaw: {
      type: 'boolean',
      default: true,
      description: 'Keep the untyped source record in meta.raw.',
    },
    schema: {
      type: 'object',
      additionalProperties: false,
      description: 'Folded in from the pipeline-root schema: block.',
      properties: {
        mode: {
          enum: ['infer', 'declared'],
          default: 'infer',
          description:
            'infer: discover() samples rows and reports inferred types. declared: only declared fields appear in the schema.',
        },
        sampleRows: {
          type: 'integer',
          minimum: 1,
          default: 1000,
          description: 'Rows sampled for inference.',
        },
        onConflict: {
          enum: ['widen', 'exception', 'fail'],
          description: 'Honoured by the load engine (M5); ignored by the file engine.',
        },
      },
    },
    key: {
      type: 'object',
      additionalProperties: false,
      description: 'Folded in from the pipeline-root key: block. Omit for a content hash.',
      properties: {
        fields: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
          description: 'Natural key columns, in order.',
          'x-portara': { ask: 'columns' },
        },
        strategy: {
          type: 'string',
          description: 'Only a profile that owns the strategy accepts one.',
        },
      },
    },
  },
})

export const csvConfigSchema: JsonSchema = base({
  type: 'object',
  additionalProperties: false,
  description: 'CSV parsing options.',
  properties: {
    encoding: {
      type: 'string',
      default: 'utf-8',
      description: 'WHATWG encoding label: utf-8, windows-1253, latin1, utf-16le, …',
    },
    delimiter: { type: 'string', minLength: 1, default: ',', description: 'Field delimiter.' },
    quote: {
      type: 'string',
      minLength: 1,
      maxLength: 1,
      default: '"',
      description: 'Quote character.',
    },
    escape: {
      type: 'string',
      minLength: 1,
      maxLength: 1,
      default: '"',
      description: 'Escape character inside quoted cells.',
    },
    relaxColumnCount: {
      type: 'boolean',
      default: false,
      description: 'A row with fewer cells than the header gets nulls instead of failing.',
    },
    ...tabularOptions,
  },
})

export const xlsxConfigSchema: JsonSchema = base({
  type: 'object',
  additionalProperties: false,
  description: 'XLSX reading options.',
  properties: {
    sheet: {
      oneOf: [
        { type: 'string', minLength: 1 },
        { type: 'integer', minimum: 1 },
      ],
      default: 1,
      description: 'Sheet name or 1-based index.',
    },
    maxSharedStringsBytes: {
      type: 'integer',
      minimum: 1,
      default: 67108864,
      description: 'Fail closed when the shared-strings table exceeds this uncompressed size.',
    },
    ...tabularOptions,
  },
})

export const jsonConfigSchema: JsonSchema = base({
  type: 'object',
  additionalProperties: false,
  description: 'JSON reading options.',
  properties: {
    encoding: {
      type: 'string',
      default: 'utf-8',
      description: 'WHATWG encoding label. Default utf-8.',
    },
    records: {
      type: 'string',
      description: 'Dotted path to the record array, e.g. data.items. Default: the document root.',
    },
    lines: { type: 'boolean', default: false, description: 'NDJSON: one JSON record per line.' },
  },
})

const capabilities = {
  incremental: true,
  cursorKinds: ['file-watermark' as const],
  declaredSchema: true,
}

export const csvManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'csv',
  kind: 'source',
  interface: 'file',
  displayName: 'CSV files',
  version: packageVersion,
  description:
    'Reads delimited text files with a declared encoding, header row and per-column types; infers the rest.',
  configSchema: csvConfigSchema,
  capabilities,
  examples: [
    {
      title: 'Semicolon-delimited export in windows-1253 with a natural key',
      config: {
        path: './exports/customers-*.csv',
        options: { encoding: 'windows-1253', delimiter: ';' },
        fields: {
          id: { type: 'integer' },
          balance: { type: 'decimal', locale: 'el' },
          created: { type: 'date', pattern: 'dd/MM/yyyy' },
        },
        key: { fields: ['id'] },
      },
    },
  ],
}

export const xlsxManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'xlsx',
  kind: 'source',
  interface: 'file',
  displayName: 'Excel workbooks (.xlsx)',
  version: packageVersion,
  description: 'Reads one sheet of an .xlsx workbook with a header row and per-column types.',
  configSchema: xlsxConfigSchema,
  capabilities,
  examples: [
    {
      title: 'A report sheet with a title block above the header',
      config: {
        path: './reports/*.xlsx',
        options: { sheet: 1, headerRow: 7 },
        fields: {
          Amount: { type: 'decimal', scale: 2 },
          Date: { type: 'date', pattern: 'dd/MM/yyyy' },
        },
      },
    },
  ],
}

export const jsonManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'json',
  kind: 'source',
  interface: 'file',
  displayName: 'JSON and NDJSON files',
  version: packageVersion,
  description: 'Reads a JSON array (optionally under a path) or newline-delimited JSON.',
  configSchema: jsonConfigSchema,
  capabilities,
  examples: [
    {
      title: 'Records under data.items',
      config: { path: './dump.json', options: { records: 'data.items' }, key: { fields: ['id'] } },
    },
    { title: 'NDJSON', config: { path: './events-*.ndjson', options: { lines: true } } },
  ],
}

const position = (description: string): JsonSchema => ({ type: 'integer', minimum: 1, description })

const recordNullTokens: JsonSchema = {
  type: 'array',
  items: { type: 'string' },
  default: [''],
  description: 'Values read as null, besides a blank value. Default [""].',
}

export const flrConfigSchema: JsonSchema = base(
  {
    type: 'object',
    additionalProperties: false,
    required: ['columns'],
    description: 'Fixed-length record options.',
    properties: {
      encoding: {
        type: 'string',
        default: 'utf-8',
        description: 'WHATWG encoding label: utf-8, windows-1253, latin1, …',
      },
      recordSeparator: {
        enum: ['newline', 'none'],
        default: 'newline',
        description:
          'newline: one record per line (LF or CRLF). none: the file has no line breaks and is cut into blocks of recordLength.',
      },
      recordLength: {
        type: 'integer',
        minimum: 1,
        description:
          'Characters per record. When set, a record of any other length is a parse error. Required with recordSeparator: none.',
      },
      skipLines: {
        type: 'integer',
        minimum: 0,
        default: 0,
        description: 'Records skipped at the top of the file (a header line).',
      },
      skipFooterLines: {
        type: 'integer',
        minimum: 0,
        default: 0,
        description: 'Records skipped at the bottom of the file (a trailer line).',
      },
      include: {
        type: 'object',
        additionalProperties: false,
        required: ['start', 'length', 'equals'],
        description:
          'Read only the records whose characters at start…start+length−1 equal `equals`; the others are skipped and counted.',
        properties: {
          start: position('1-based position of the marker.'),
          length: position('Length of the marker.'),
          equals: { type: 'string', minLength: 1, description: 'The marker of a data record.' },
        },
      },
      columns: {
        type: 'array',
        minItems: 1,
        description:
          'The columns, by position. Positions count characters after decoding. Values are trimmed; a blank value is null.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'start', 'length'],
          properties: {
            name: { type: 'string', minLength: 1, description: 'Column name.' },
            start: position('1-based position of the first character.'),
            length: position('Number of characters.'),
          },
        },
      },
      relaxLineLength: {
        type: 'boolean',
        default: false,
        description: 'A record too short for a column gives null for it instead of failing.',
      },
      nullTokens: recordNullTokens,
    },
  },
  ['path', 'options'],
)

const ELEMENT_PATH = '^[^/:\\s]+(/[^/:\\s]+)*$'

export const xmlConfigSchema: JsonSchema = base(
  {
    type: 'object',
    additionalProperties: false,
    required: ['records'],
    description: 'XML reading options.',
    properties: {
      encoding: {
        type: 'string',
        description:
          'WHATWG encoding label. When omitted, the encoding named in the file’s XML declaration or its BOM is used, else utf-8.',
      },
      records: {
        type: 'string',
        pattern: ELEMENT_PATH,
        description:
          'Element path from the root, root included, e.g. Orders/Order. Every match is one record. Names are matched without a namespace prefix: write it without prefixes.',
      },
      arrays: {
        type: 'array',
        items: { type: 'string', pattern: ELEMENT_PATH },
        description:
          'Paths, relative to the record, of elements that may repeat, e.g. Lines/Line. They become lists. An element that repeats without being listed is a parse error.',
      },
      nullTokens: recordNullTokens,
      maxRecordBytes: {
        type: 'integer',
        minimum: 1,
        default: 16777216,
        description:
          'Fail closed when one record exceeds this many characters; catches a records path that matches the whole document.',
      },
    },
  },
  ['path', 'options'],
)

export const flrManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'flr',
  kind: 'source',
  interface: 'file',
  displayName: 'Fixed-length record files',
  version: packageVersion,
  description:
    'Reads text files whose columns sit at fixed character positions, with lines to skip and a marker filter. Trailing signs and packed decimals are not supported.',
  configSchema: flrConfigSchema,
  capabilities,
  examples: [
    {
      title:
        'A windows-1253 file with a header line, a trailer line and amounts with two implied decimals',
      config: {
        path: './in/payments-*.txt',
        options: {
          encoding: 'windows-1253',
          recordLength: 53,
          skipLines: 1,
          skipFooterLines: 1,
          include: { start: 1, length: 1, equals: 'D' },
          columns: [
            { name: 'id', start: 2, length: 10 },
            { name: 'name', start: 12, length: 30 },
            { name: 'amount', start: 42, length: 12 },
          ],
        },
        fields: { amount: { type: 'decimal', impliedDecimals: 2 } },
        key: { fields: ['id'] },
      },
    },
  ],
}

export const xmlManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'xml',
  kind: 'source',
  interface: 'file',
  displayName: 'XML files',
  version: packageVersion,
  description:
    'Reads one record per repeated element, flattened to dotted field names (Customer.City, Total.@Ccy), as a stream. Parent values are not inherited.',
  configSchema: xmlConfigSchema,
  capabilities,
  examples: [
    {
      title: 'Orders with a currency attribute and repeated lines',
      config: {
        path: './in/orders-*.xml',
        options: { records: 'Orders/Order', arrays: ['Lines/Line'] },
        fields: { Total: { type: 'decimal' }, Date: { type: 'date' } },
        key: { fields: ['@id'] },
      },
    },
  ],
}

const points = (description: string): JsonSchema => ({ type: 'number', minimum: 0, description })

export const pdfConfigSchema: JsonSchema = base(
  {
    type: 'object',
    additionalProperties: false,
    required: ['columns'],
    description:
      'Options for a PDF with a text layer that holds a table. Run `portara detect <file>` for the column edges.',
    properties: {
      pages: {
        description: 'Pages to read: all (the default), one page number, or a list such as 1,3-5.',
        oneOf: [
          { type: 'integer', minimum: 1 },
          { type: 'string', pattern: '^(all|\\s*\\d+(-\\d+)?\\s*(,\\s*\\d+(-\\d+)?\\s*)*)$' },
        ],
      },
      header: {
        type: 'object',
        additionalProperties: false,
        required: ['required'],
        description:
          'The line that starts the table: the first line whose text contains every required name. Without it, rows start at the top of the area on every page.',
        properties: {
          required: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            minItems: 1,
            description: 'Texts the header line must contain, as printed in the PDF.',
          },
          repeats: {
            type: 'boolean',
            default: true,
            description:
              'true: rows are read only on pages that have the header line. false: the header is on the first table page only and later pages are read from the top of the area.',
          },
        },
      },
      columns: {
        type: 'array',
        minItems: 1,
        description:
          'The columns, by horizontal range in points from the left edge of the page. A piece of text belongs to the column that contains its middle point. Ranges must not overlap.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'from', 'to'],
          properties: {
            name: {
              type: 'string',
              minLength: 1,
              description: 'Column name in the record; need not equal the header text.',
            },
            from: points('Left edge.'),
            to: points('Right edge.'),
          },
        },
      },
      rowAnchor: {
        type: 'string',
        minLength: 1,
        description:
          'A column every row has a value in. A line with a value there starts a new record; any other line continues the record above (a wrapped description). Without it every line is a record.',
        'x-portara': { ask: 'column' },
      },
      ignoreLines: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description:
          'Regular expressions; a line whose text matches one is dropped (page numbers, carried-forward balances).',
      },
      endBefore: {
        type: 'string',
        minLength: 1,
        description: 'Regular expression; the table on a page ends before the first matching line.',
      },
      area: {
        type: 'object',
        additionalProperties: false,
        required: ['top', 'bottom'],
        description: 'Read only the lines between two distances from the top of the page.',
        properties: {
          top: points('Points from the top of the page.'),
          bottom: points('Points from the top of the page; greater than top.'),
        },
      },
      lineTolerance: {
        type: 'number',
        minimum: 0,
        default: 2,
        description:
          'Pieces of text whose baselines differ by at most this many points are one line.',
      },
      nullTokens: recordNullTokens,
      maxBytes: {
        type: 'integer',
        minimum: 1,
        default: 67108864,
        description: 'Fail closed above this file size: a PDF is held in memory whole.',
      },
    },
  },
  ['path', 'options'],
)

export const pdfManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'pdf',
  kind: 'source',
  interface: 'file',
  displayName: 'PDF tables (text PDFs)',
  version: packageVersion,
  description:
    'Reads one record per table row of a PDF that has a text layer. Column edges, the row anchor and the lines to ignore come from the YAML; scans, forms, rotated pages and encrypted files fail.',
  configSchema: pdfConfigSchema,
  capabilities,
  examples: [
    {
      title: 'A statement with a repeated header, wrapped descriptions and a page footer',
      config: {
        path: './in/statement-*.pdf',
        options: {
          header: { required: ['Date', 'Description', 'Amount'] },
          columns: [
            { name: 'Date', from: 40, to: 95 },
            { name: 'Description', from: 95, to: 380 },
            { name: 'Amount', from: 380, to: 470 },
          ],
          rowAnchor: 'Date',
          ignoreLines: ['^Page \\d+ of \\d+$'],
          endBefore: '^Closing balance',
        },
        fields: {
          Date: { type: 'date', pattern: 'dd/MM/yyyy' },
          Amount: { type: 'decimal', locale: 'en' },
        },
      },
    },
  ],
}
