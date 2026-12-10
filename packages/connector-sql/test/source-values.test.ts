import { noopLogger } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { connectSource } from '../src/connect.js'
import { SqlSourceConfigError } from '../src/source-plan.js'
import {
  bytesToJson,
  dateToIso,
  floatToJson,
  int8ToJson,
  mysqlTypeCast,
  numericToJson,
  pgTypeParser,
  timestampTextToIso,
} from '../src/source-values.js'

describe('int8ToJson', () => {
  it('a safe integer becomes a number', () => {
    expect(int8ToJson('42')).toBe(42)
    expect(int8ToJson('-9007199254740991')).toBe(-9007199254740991)
  })
  it('beyond 2^53 the text is kept', () => {
    expect(int8ToJson('9007199254740993')).toBe('9007199254740993')
    expect(int8ToJson('18446744073709551615')).toBe('18446744073709551615')
  })
})

describe('numericToJson', () => {
  it('a decimal that round-trips becomes a number', () => {
    expect(numericToJson('12.50')).toBe(12.5)
    expect(numericToJson('-12.50')).toBe(-12.5)
    expect(numericToJson('100')).toBe(100)
    expect(numericToJson('100.00')).toBe(100)
    expect(numericToJson('0.1')).toBe(0.1)
  })
  it('a decimal Number cannot carry exactly keeps its text', () => {
    expect(numericToJson('0.12345678901234567890')).toBe('0.12345678901234567890')
    expect(numericToJson('12345678901234567890123')).toBe('12345678901234567890123')
    expect(numericToJson('0.0000001')).toBe('0.0000001') // String(1e-7) is '1e-7'
  })
  it('an integral decimal beyond 2^53 keeps its text, like int8', () => {
    expect(numericToJson('9007199254740994')).toBe('9007199254740994')
    expect(numericToJson('9007199254740994.00')).toBe('9007199254740994.00')
    expect(numericToJson('42')).toBe(42)
    expect(numericToJson('12.5')).toBe(12.5)
  })
  it('every zero, signed or scaled, is the number 0 (never -0)', () => {
    for (const z of ['0', '0.00', '-0', '-0.00']) {
      expect(Object.is(numericToJson(z), 0)).toBe(true)
    }
  })
  it('NaN and the infinities keep their text', () => {
    expect(numericToJson('NaN')).toBe('NaN')
    expect(numericToJson('Infinity')).toBe('Infinity')
    expect(numericToJson('-Infinity')).toBe('-Infinity')
  })
})

describe('floatToJson', () => {
  it('a finite float is the number, -0 as 0', () => {
    expect(floatToJson('1.5')).toBe(1.5)
    expect(floatToJson('1e+100')).toBe(1e100)
    expect(Object.is(floatToJson('-0'), 0)).toBe(true)
  })
  it('a non-finite float is a fixed string', () => {
    expect(floatToJson('NaN')).toBe('NaN')
    expect(floatToJson('Infinity')).toBe('Infinity')
    expect(floatToJson('-Infinity')).toBe('-Infinity')
  })
})

describe('dateToIso', () => {
  it('emits full ISO-8601 UTC', () => {
    expect(dateToIso(new Date(Date.UTC(2024, 0, 2, 3, 4, 5, 6)))).toBe('2024-01-02T03:04:05.006Z')
  })
})

describe('timestampTextToIso', () => {
  it('a zoneless timestamp is read as UTC', () => {
    expect(timestampTextToIso('2024-01-02 03:04:05')).toBe('2024-01-02T03:04:05.000Z')
    expect(timestampTextToIso('2024-01-02 03:04:05.5')).toBe('2024-01-02T03:04:05.500Z')
  })
  it('an offset is folded into UTC', () => {
    expect(timestampTextToIso('2024-01-02 03:04:05+02')).toBe('2024-01-02T01:04:05.000Z')
    expect(timestampTextToIso('2024-01-02 03:04:05-05:30')).toBe('2024-01-02T08:34:05.000Z')
    expect(timestampTextToIso('2024-01-01 00:00:00+00')).toBe('2024-01-01T00:00:00.000Z')
  })
  it('sub-millisecond digits are kept, trailing zeros past the third dropped', () => {
    expect(timestampTextToIso('2024-01-02 03:04:05.123456')).toBe('2024-01-02T03:04:05.123456Z')
    expect(timestampTextToIso('2024-01-02 03:04:05.123400+00')).toBe('2024-01-02T03:04:05.1234Z')
    expect(timestampTextToIso('2024-01-02 03:04:05.123000')).toBe('2024-01-02T03:04:05.123Z')
  })
  it('years below 100 are not shifted to the 1900s', () => {
    expect(timestampTextToIso('0044-03-15 12:00:00')).toBe('0044-03-15T12:00:00.000Z')
  })
  it('text that is not a calendar timestamp passes through unchanged', () => {
    for (const t of [
      'infinity',
      '-infinity',
      '0044-03-15 12:00:00 BC',
      '0000-00-00 00:00:00',
      '10000-01-01 00:00:00',
    ]) {
      expect(timestampTextToIso(t)).toBe(t)
    }
  })
})

describe('bytesToJson', () => {
  it('base64', () => {
    expect(bytesToJson(new Uint8Array([1, 2, 3]))).toBe('AQID')
    expect(bytesToJson(Buffer.from([1, 2, 3]).subarray(1))).toBe('AgM=')
  })
})

describe('pgTypeParser', () => {
  const parse = (oid: number, text: string): unknown => pgTypeParser(oid, 'text')(text)
  it('installs the rules on int8, numeric, date, timestamp, timestamptz, bytea', () => {
    expect(parse(20, '42')).toBe(42)
    expect(parse(20, '9007199254740993')).toBe('9007199254740993')
    expect(parse(1700, '12.50')).toBe(12.5)
    expect(parse(1082, '2024-01-02')).toBe('2024-01-02')
    expect(parse(1114, '2024-01-02 03:04:05.123456')).toBe('2024-01-02T03:04:05.123456Z')
    expect(parse(1184, '2024-01-02 03:04:05+02')).toBe('2024-01-02T01:04:05.000Z')
    expect(parse(17, '\\x010203')).toBe('AQID')
    expect(parse(701, 'NaN')).toBe('NaN')
    expect(parse(700, '1.5')).toBe(1.5)
    expect(parse(1186, '1 day 02:00:00')).toBe('1 day 02:00:00')
  })
  it('arrays of those types get the same rules (no Date or Buffer leaks)', () => {
    expect(parse(1016, '{1,9007199254740993,NULL}')).toEqual([1, '9007199254740993', null])
    expect(parse(1231, '{12.50,0.12345678901234567890}')).toEqual([12.5, '0.12345678901234567890'])
    expect(parse(1182, '{2024-01-02}')).toEqual(['2024-01-02'])
    expect(parse(1115, '{"2024-01-02 03:04:05"}')).toEqual(['2024-01-02T03:04:05.000Z'])
    expect(parse(1185, '{"2024-01-02 03:04:05+00"}')).toEqual(['2024-01-02T03:04:05.000Z'])
    expect(parse(1001, '{"\\\\x010203"}')).toEqual(['AQID'])
    expect(parse(1021, '{1.5,NaN}')).toEqual([1.5, 'NaN'])
    expect(parse(1022, '{-Infinity,2}')).toEqual(['-Infinity', 2])
    expect(parse(1187, '{"1 day","02:00:00"}')).toEqual(['1 day', '02:00:00'])
  })
  it('falls back to the default parser for any other type', () => {
    expect(parse(23, '7')).toBe(7)
    expect(parse(16, 't')).toBe(true)
    expect(parse(25, 'x')).toBe('x')
  })
})

describe('mysqlTypeCast', () => {
  const field = (type: string, text: string | null) => ({ type, string: () => text })
  const never = (): unknown => {
    throw new Error('next() must not be called')
  }
  it('installs the rules on LONGLONG, DECIMAL, DATE, DATETIME, TIMESTAMP', () => {
    expect(mysqlTypeCast(field('LONGLONG', '42'), never)).toBe(42)
    expect(mysqlTypeCast(field('LONGLONG', '18446744073709551615'), never)).toBe(
      '18446744073709551615',
    )
    expect(mysqlTypeCast(field('NEWDECIMAL', '12.50'), never)).toBe(12.5)
    expect(mysqlTypeCast(field('DECIMAL', '-0.00'), never)).toBe(0)
    expect(mysqlTypeCast(field('DATE', '2024-01-02'), never)).toBe('2024-01-02')
    expect(mysqlTypeCast(field('DATETIME', '2024-01-02 03:04:05.120000'), never)).toBe(
      '2024-01-02T03:04:05.120Z',
    )
    expect(mysqlTypeCast(field('TIMESTAMP', '2024-01-02 03:04:05'), never)).toBe(
      '2024-01-02T03:04:05.000Z',
    )
    expect(mysqlTypeCast(field('DATETIME', '0000-00-00 00:00:00'), never)).toBe(
      '0000-00-00 00:00:00',
    )
  })
  it('NULL stays null', () => {
    for (const t of ['LONGLONG', 'NEWDECIMAL', 'DATE', 'DATETIME', 'TIMESTAMP'])
      expect(mysqlTypeCast(field(t, null), never)).toBeNull()
  })
  it('any Buffer the default cast yields (BLOB, BINARY, BIT) becomes base64', () => {
    expect(mysqlTypeCast(field('BLOB', null), () => Buffer.from([1, 2, 3]))).toBe('AQID')
    expect(mysqlTypeCast(field('STRING', null), () => Buffer.from([1, 2, 3]))).toBe('AQID')
  })
  it('everything else is the default cast', () => {
    expect(mysqlTypeCast(field('BLOB', null), () => 'a text column')).toBe('a text column')
    expect(mysqlTypeCast(field('LONG', null), () => 7)).toBe(7)
  })
})

describe('connectSource', () => {
  it('validates the DSN like connect, failing with SqlSourceConfigError', () => {
    expect(() => connectSource('postgres', 'not a dsn', noopLogger)).toThrow(SqlSourceConfigError)
    expect(() => connectSource('mysql', 'postgres://u@h/d', noopLogger)).toThrow(
      SqlSourceConfigError,
    )
    expect(() => connectSource('mysql', 'mysql://u@h/d?ssl=1', noopLogger)).toThrow(
      /query parameters/,
    )
  })
  it('builds a lazy handle for both flavours', async () => {
    for (const [id, dsn] of [
      ['postgres', 'postgres://u@h:5432/d'],
      ['mysql', 'mysql://u@h:3306/d'],
    ] as const) {
      const db = connectSource(id, dsn, noopLogger)
      await db.destroy()
    }
  })
})
