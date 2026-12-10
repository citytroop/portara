export interface DecimalOptions {
  decimalSeparator: string
  groupSeparator?: string
  scale?: number
}

export const DECIMAL_LOCALES: Record<string, { decimalSeparator: string; groupSeparator: string }> =
  {
    en: { decimalSeparator: '.', groupSeparator: ',' },
    de: { decimalSeparator: ',', groupSeparator: '.' },
    el: { decimalSeparator: ',', groupSeparator: '.' },
    fr: { decimalSeparator: ',', groupSeparator: ' ' },
  }

/** No-break and narrow no-break spaces, as French-locale exports write the thousands separator. */
const SPACES = /[\u00A0\u202F]/g

/**
 * Renders sign + digit strings as a canonical decimal: one leading zero at
 * most, `scale` decimals when given (rounded half away from zero on the digit
 * string, so no float is involved), and never `-0`.
 */
function render(neg: boolean, int: string, frac: string, scale: number | undefined): string {
  let i = int.replace(/^0+(?=\d)/, '')
  let f = frac
  if (scale !== undefined) {
    if (f.length > scale) {
      const keep = f.slice(0, scale)
      const roundUp = (f[scale] as string) >= '5'
      let digits = (i + keep).split('').map(Number)
      if (roundUp) {
        let k = digits.length - 1
        while (k >= 0 && digits[k] === 9) digits[k--] = 0
        if (k < 0) digits = [1, ...digits]
        else (digits[k] as number)++
      }
      const s = digits.join('')
      i = scale === 0 ? s : s.slice(0, s.length - scale)
      f = scale === 0 ? '' : s.slice(s.length - scale)
      i = i.replace(/^0+(?=\d)/, '') || '0'
    } else {
      f = f.padEnd(scale, '0')
    }
  }
  const zero = /^0*$/.test(i) && /^0*$/.test(f)
  return `${neg && !zero ? '-' : ''}${i || '0'}${f.length > 0 ? `.${f}` : ''}`
}

/** A decimal string, or undefined when the text is not one under these separators. */
export function parseDecimalText(text: string, opts: DecimalOptions): string | undefined {
  let s = text.trim().replace(SPACES, ' ')
  if (s === '') return undefined
  let neg = false
  if (s.startsWith('-') || s.startsWith('+')) {
    neg = s.startsWith('-')
    s = s.slice(1)
  }
  const parts = s.split(opts.decimalSeparator)
  if (parts.length > 2) return undefined
  let int = parts[0] as string
  const frac = parts[1] ?? ''
  if (opts.groupSeparator !== undefined && int.includes(opts.groupSeparator)) {
    const groups = int.split(opts.groupSeparator)
    const bad = groups.some(
      (g, k) => !/^\d+$/.test(g) || (k > 0 && g.length !== 3) || (k === 0 && g.length > 3),
    )
    if (bad) return undefined
    int = groups.join('')
  }
  if (!/^\d*$/.test(int) || !/^\d*$/.test(frac) || (int === '' && frac === '')) return undefined
  return render(neg, int, frac, opts.scale)
}

/** A JSON number as a decimal string: shortest round-trip form, never exponent notation. */
export function decimalFromNumber(n: number, scale?: number): string {
  if (!Number.isFinite(n)) throw new Error(`decimalFromNumber: not finite: ${String(n)}`)
  let s = String(Math.abs(n))
  if (s.includes('e')) {
    const [m, e] = s.split('e') as [string, string]
    const exp = Number(e)
    const [mi, mf = ''] = m.split('.') as [string, string?]
    const digits = mi + mf
    const point = mi.length + exp
    s =
      point <= 0
        ? `0.${'0'.repeat(-point)}${digits}`
        : point >= digits.length
          ? digits + '0'.repeat(point - digits.length)
          : `${digits.slice(0, point)}.${digits.slice(point)}`
  }
  const [int, frac = ''] = s.split('.') as [string, string?]
  return render(n < 0, int, frac, scale)
}

export function negateDecimal(s: string): string {
  if (/^-?0(\.0*)?$/.test(s)) return s.replace(/^-/, '')
  return s.startsWith('-') ? s.slice(1) : `-${s}`
}

/**
 * Digits with an implied decimal point, as fixed-length files write amounts:
 * `000000012345` with two implied decimals is `123.45`. Undefined when the
 * text is anything but an optional sign and digits.
 */
export function parseImpliedDecimal(
  text: string,
  impliedDecimals: number,
  scale?: number,
): string | undefined {
  const m = /^([+-]?)(\d+)$/.exec(text.trim())
  if (m === null) return undefined
  const digits = (m[2] as string).padStart(impliedDecimals + 1, '0')
  const cut = digits.length - impliedDecimals
  return render(m[1] === '-', digits.slice(0, cut), digits.slice(cut), scale)
}
