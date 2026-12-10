import chardet from 'chardet'
import { TextDecoder } from 'node:util'

import type { Finding } from './tabular.js'

const BOM_UTF8 = [0xef, 0xbb, 0xbf]

export function detectEncoding(head: Buffer): Finding {
  const property = '/options/encoding'
  if (
    head.length >= 3 &&
    head[0] === BOM_UTF8[0] &&
    head[1] === BOM_UTF8[1] &&
    head[2] === BOM_UTF8[2]
  ) {
    return { property, value: 'utf-8', confidence: 1 }
  }
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) {
    return { property, value: 'utf-16le', confidence: 1 }
  }
  if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) {
    return { property, value: 'utf-16be', confidence: 1 }
  }
  try {
    // The last few bytes may cut a multi-byte character: judge the rest.
    new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, Math.max(0, head.length - 4)))
    return { property, value: 'utf-8', confidence: 1 }
  } catch {
    const guesses = chardet.analyse(head).slice(0, 4)
    const best = guesses[0]
    const label = (n: string): string => n.toLowerCase()
    return {
      property,
      value: best ? label(best.name) : 'windows-1252',
      confidence: best ? Math.min(best.confidence / 100, 0.9) : 0.3,
      alternatives: guesses.slice(1).map((g) => label(g.name)),
    }
  }
}

const CANDIDATES = [',', ';', '\t', '|']

/** The delimiter whose count is the same on every non-empty sampled line; the most frequent one at lower confidence otherwise. */
export function detectDelimiter(lines: string[]): Finding {
  const property = '/options/delimiter'
  // Quoted cells may hold delimiters: count outside quotes.
  const sample = lines
    .filter((l) => l.trim() !== '')
    .slice(0, 20)
    .map((l) => l.replace(/"[^"]*"/g, ''))
  const count = (l: string, d: string): number => l.split(d).length - 1
  const consistent = CANDIDATES.filter((d) => {
    const counts = sample.map((l) => count(l, d))
    return counts.length > 0 && (counts[0] as number) > 0 && counts.every((c) => c === counts[0])
  })
  if (consistent.length === 1) return { property, value: consistent[0] as string, confidence: 1 }
  const scored = CANDIDATES.map((d) => ({
    d,
    n: sample.reduce((a, l) => a + count(l, d), 0),
  })).sort((a, b) => b.n - a.n)
  const best = scored[0] as { d: string; n: number }
  return {
    property,
    value: best.n > 0 ? best.d : ',',
    confidence: best.n > 0 ? 0.5 : 0.3,
    alternatives: scored
      .slice(1)
      .filter((s) => s.n > 0)
      .map((s) => s.d),
  }
}
