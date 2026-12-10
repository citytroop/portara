import pg from 'pg'

/*
 * Value normalization for the SQL sources, applied at the driver so a payload is plain JSON
 * (no Date, Buffer, bigint or undefined). These rules feed the idempotency keys: changing any
 * of them changes the keys of existing rows and is a breaking change.
 */

/** int8 / BIGINT text: a safe integer becomes a number, anything wider keeps its text. */
export function int8ToJson(v: string): number | string {
  const n = Number(v)
  return Number.isSafeInteger(n) && String(n) === v ? n : v
}

/**
 * numeric / DECIMAL text: the canonical decimal (trailing fractional zeros and a bare point
 * stripped, sign kept) becomes a number when `String(Number(canonical))` reproduces it exactly;
 * otherwise the original text is kept (precision beyond a double, exponent notation, NaN,
 * Infinity). An integral value additionally must be a safe integer, as for int8, so one column
 * never mixes numbers and strings above 2^53 (`'9007199254740994'` stays text). Every zero,
 * signed or scaled (`-0`, `-0.00`, `0.00`), is the number `0`, never `-0`.
 */
export function numericToJson(v: string): number | string {
  const canonical = v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v
  if (canonical === '0' || canonical === '-0') return 0
  const n = Number(canonical)
  if (!canonical.includes('.') && !Number.isSafeInteger(n)) return v
  return Number.isFinite(n) && String(n) === canonical ? n : v
}

/**
 * float4 / float8 text: a finite value is the number (`-0` as `0`); a non-finite one is the
 * string `'NaN'`, `'Infinity'` or `'-Infinity'`, since JSON has no such numbers.
 */
export function floatToJson(v: string): number | string {
  const n = Number(v)
  if (Number.isNaN(n)) return 'NaN'
  if (!Number.isFinite(n)) return n > 0 ? 'Infinity' : '-Infinity'
  return n === 0 ? 0 : n
}

/** Full ISO-8601 UTC, millisecond precision: `2024-01-02T03:04:05.006Z`. */
export function dateToIso(v: Date): string {
  return v.toISOString()
}

/** Raw bytes as standard base64. */
export function bytesToJson(v: Uint8Array): string {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64')
}

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:([+-])(\d{2})(?::?(\d{2}))?(?::?(\d{2}))?)?$/

/**
 * Timestamp text as the drivers send it (`2024-01-02 03:04:05.123456+02`) to ISO-8601 UTC in
 * the `dateToIso` shape. A zoneless value (pg `timestamp`, mysql DATETIME) is read as UTC; an
 * offset is folded in. Sub-millisecond digits are kept (`.123456Z`, trailing zeros past the third
 * dropped) so a keyset cursor on a microsecond column never loses its position. Text that is not
 * a valid calendar timestamp (`infinity`, BC dates, mysql zero dates, five-digit years such as
 * `10000-01-01 00:00:00`) passes through unchanged.
 *
 * The fractional width varies (`.123Z`, `.1234Z`, `.123456Z`), so these strings are NOT
 * lexicographically ordered across widths and must never be compared as strings: the engine
 * takes each page's cursor from its last row, and the database's order is authoritative.
 */
export function timestampTextToIso(text: string): string {
  const m = TIMESTAMP.exec(text)
  if (m === null) return text
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const frac = m[7] ?? ''
  const at = new Date(0)
  at.setUTCFullYear(y, mo - 1, d) // not Date.UTC: it maps years 0-99 to 1900-1999
  at.setUTCHours(h, mi, s, Number(frac.slice(0, 3).padEnd(3, '0')))
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return text
  if (at.getUTCHours() !== h || at.getUTCMinutes() !== mi || at.getUTCSeconds() !== s) return text
  if (m[8] !== undefined) {
    const offset = (Number(m[9]) * 60 + Number(m[10] ?? 0)) * 60 + Number(m[11] ?? 0)
    at.setTime(at.getTime() - (m[8] === '-' ? -1 : 1) * offset * 1000)
  }
  const iso = dateToIso(at)
  const micros = frac.slice(3).replace(/0+$/, '')
  return micros === '' ? iso : `${iso.slice(0, -1)}${micros}Z`
}

const identity = (v: string): string => v

/** pg text-format element parsers by OID, and their array OIDs. */
const PG_RULES = new Map<number, (v: string) => unknown>([
  [20, int8ToJson], // int8
  [1700, numericToJson], // numeric
  [1082, identity], // date: the calendar date as sent, never a local-midnight Date
  [1114, timestampTextToIso], // timestamp
  [1184, timestampTextToIso], // timestamptz
  [17, (v) => bytesToJson(pg.types.getTypeParser(17, 'text')(v) as Buffer)], // bytea
  [700, floatToJson], // float4
  [701, floatToJson], // float8
  [1186, identity], // interval: the driver text, never a PostgresInterval object
])
const PG_ARRAYS = new Map<number, number>([
  [1016, 20],
  [1231, 1700],
  [1182, 1082],
  [1115, 1114],
  [1185, 1184],
  [1001, 17],
  [1021, 700],
  [1022, 701],
  [1187, 1186],
])

// pg-types' typings declare arrayParser as a function; at run time it is `{ create(...).parse() }`.
const arrayParser = pg.types.arrayParser as unknown as {
  create: (
    source: string,
    transform: (entry: string | null) => unknown,
  ) => { parse: () => unknown[] }
}

/**
 * The `getTypeParser` handed to a source pool: the rules above for int8, numeric, float4,
 * float8, date, timestamp, timestamptz, interval, bytea and arrays of them; pg's default parser for every other type.
 */
export function pgTypeParser(
  oid: number,
  format: 'text' | 'binary' = 'text',
): (v: string) => unknown {
  if (format === 'text') {
    const rule = PG_RULES.get(oid)
    if (rule !== undefined) return rule
    const element = PG_RULES.get(PG_ARRAYS.get(oid) ?? -1)
    if (element !== undefined)
      return (v) => arrayParser.create(v, (e) => (e === null ? null : element(e))).parse()
  }
  return pg.types.getTypeParser(oid, format) as (v: string) => unknown
}

/** The slice of a mysql2 typeCast field these rules read. */
export interface MysqlCastField {
  type: string
  string: () => string | null
}

const orNull = (v: string | null, rule: (v: string) => unknown): unknown =>
  v === null ? null : rule(v)

/**
 * The `typeCast` handed to a source pool: BIGINT and DECIMAL through the numeric rules, DATE as
 * sent, DATETIME/TIMESTAMP through `timestampTextToIso` (the session runs at UTC), and any
 * Buffer the default cast yields (BLOB, BINARY, VARBINARY, BIT) as base64. Text BLOB columns
 * (TEXT) come back from the default cast as strings and are left alone.
 */
export function mysqlTypeCast(field: MysqlCastField, next: () => unknown): unknown {
  switch (field.type) {
    case 'LONGLONG':
      return orNull(field.string(), int8ToJson)
    case 'DECIMAL':
    case 'NEWDECIMAL':
      return orNull(field.string(), numericToJson)
    case 'DATE':
    case 'NEWDATE':
      return field.string()
    case 'DATETIME':
    case 'DATETIME2':
    case 'TIMESTAMP':
    case 'TIMESTAMP2':
      return orNull(field.string(), timestampTextToIso)
    default: {
      const v = next()
      return v instanceof Uint8Array ? bytesToJson(v) : v
    }
  }
}
