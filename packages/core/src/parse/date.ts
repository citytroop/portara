const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

type Token = 'yyyy' | 'yy' | 'MMM' | 'MM' | 'M' | 'dd' | 'd' | 'HH' | 'mm' | 'ss' | 'SSS'
const TOKENS: Token[] = ['yyyy', 'yy', 'MMM', 'MM', 'M', 'dd', 'd', 'HH', 'mm', 'ss', 'SSS']
const TOKEN_RE: Record<Token, string> = {
  yyyy: '(\\d{4})',
  yy: '(\\d{2})',
  MMM: '([A-Za-z]{3})',
  MM: '(\\d{2})',
  M: '(\\d{1,2})',
  dd: '(\\d{2})',
  d: '(\\d{1,2})',
  HH: '(\\d{2})',
  mm: '(\\d{2})',
  ss: '(\\d{2})',
  SSS: '(\\d{3})',
}

export interface CompiledPattern {
  re: RegExp
  tokens: Token[]
}

/** Turns a pattern such as `dd/MM/yyyy` into an anchored regex; other characters are literals. */
export function compilePattern(pattern: string): CompiledPattern {
  let re = ''
  const tokens: Token[] = []
  for (let i = 0; i < pattern.length;) {
    const t = TOKENS.find((tok) => pattern.startsWith(tok, i))
    if (t !== undefined) {
      re += TOKEN_RE[t]
      tokens.push(t)
      i += t.length
    } else {
      re += (pattern[i] as string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      i++
    }
  }
  return { re: new RegExp(`^${re}$`), tokens }
}

interface Parts {
  y: number
  mo: number
  d: number
  h: number
  mi: number
  s: number
  ms: number
}

function partsOf(text: string, p: CompiledPattern): Parts | undefined {
  const m = p.re.exec(text.trim())
  if (!m) return undefined
  const out: Parts = { y: 1970, mo: 1, d: 1, h: 0, mi: 0, s: 0, ms: 0 }
  p.tokens.forEach((t, i) => {
    const v = m[i + 1] as string
    switch (t) {
      case 'yyyy':
        out.y = Number(v)
        break
      case 'yy':
        out.y = Number(v) >= 70 ? 1900 + Number(v) : 2000 + Number(v)
        break
      case 'MMM':
        out.mo = MONTHS.indexOf(v.toLowerCase()) + 1
        break
      case 'MM':
      case 'M':
        out.mo = Number(v)
        break
      case 'dd':
      case 'd':
        out.d = Number(v)
        break
      case 'HH':
        out.h = Number(v)
        break
      case 'mm':
        out.mi = Number(v)
        break
      case 'ss':
        out.s = Number(v)
        break
      case 'SSS':
        out.ms = Number(v)
        break
    }
  })
  if (out.mo < 1 || out.mo > 12 || out.d < 1 || out.h > 23 || out.mi > 59 || out.s > 59) {
    return undefined
  }
  const probe = new Date(Date.UTC(out.y, out.mo - 1, out.d))
  if (probe.getUTCMonth() !== out.mo - 1 || probe.getUTCDate() !== out.d) return undefined
  return out
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

export function parseDate(text: string, p: CompiledPattern): string | undefined {
  const x = partsOf(text, p)
  return x === undefined ? undefined : `${pad(x.y, 4)}-${pad(x.mo)}-${pad(x.d)}`
}

/** The zone's offset from UTC, in minutes, at the given UTC instant. */
function offsetMinutes(zone: string, utc: Date): number | undefined {
  let fmt: Intl.DateTimeFormat
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return undefined
  }
  const parts = fmt.formatToParts(utc)
  const get = (type: string): number => Number(parts.find((q) => q.type === type)?.value)
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  )
  return (asUtc - utc.getTime()) / 60_000
}

export function parseDateTime(
  text: string,
  p: CompiledPattern,
  timezone: string,
): string | undefined {
  const x = partsOf(text, p)
  if (x === undefined) return undefined
  const naive = Date.UTC(x.y, x.mo - 1, x.d, x.h, x.mi, x.s, x.ms)
  if (timezone === 'UTC') return new Date(naive).toISOString()
  // Two passes: the offset at the naive instant, then re-evaluated at the corrected one (DST edges).
  const first = offsetMinutes(timezone, new Date(naive))
  if (first === undefined) return undefined
  const second = offsetMinutes(timezone, new Date(naive - first * 60_000)) ?? first
  return new Date(naive - second * 60_000).toISOString()
}

const MS_PER_DAY = 86_400_000
const EPOCH_1900 = Date.UTC(1899, 11, 30)
const EPOCH_1904 = Date.UTC(1904, 0, 1)

/**
 * An Excel serial as an ISO date (integral serial) or datetime, in the
 * workbook's date system. Excel's 1900 system counts a 29 February 1900 that
 * never happened (serial 60), so serials below it sit one day later than the
 * 1899-12-30 epoch implies.
 */
export function excelSerialToIso(serial: number, date1904: boolean): string {
  const days = !date1904 && serial < 60 ? serial + 1 : serial
  const ms = (date1904 ? EPOCH_1904 : EPOCH_1900) + Math.round(days * MS_PER_DAY)
  const d = new Date(ms)
  return Number.isInteger(serial) ? d.toISOString().slice(0, 10) : d.toISOString()
}
