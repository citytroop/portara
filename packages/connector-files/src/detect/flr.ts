import type { JsonObject } from '@portara-io/core'

import type { Finding, Question } from './tabular.js'

import { detectDelimiter } from './csv.js'

export interface FlrProposal {
  options: JsonObject
  findings: Finding[]
  questions: Question[]
}

const filled = (lines: string[]): string[] => lines.filter((l) => l.trim() !== '')

/** A text sample reads as fixed-length when its lines all have one length and no delimiter splits them evenly. */
export function looksFixedLength(lines: string[]): boolean {
  const sample = filled(lines)
  if (sample.length < 2) return false
  const width = (sample[0] as string).length
  return (
    width >= 2 && sample.every((l) => l.length === width) && detectDelimiter(sample).confidence < 1
  )
}

/**
 * Column positions for a fixed-length sample: among the lines of the most
 * common length, a column is a maximal run of positions that are not blank on
 * every line. The file names nothing, so columns are c1, c2, … and a question
 * asks for real names.
 */
export function proposeFlr(lines: string[]): FlrProposal {
  const sample = filled(lines)
  const byLength = new Map<number, number>()
  for (const l of sample) byLength.set(l.length, (byLength.get(l.length) ?? 0) + 1)
  const [recordLength = 0, share = 0] =
    [...byLength].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? []
  const body = sample.filter((l) => l.length === recordLength)
  const columns: { name: string; start: number; length: number }[] = []
  let start = -1
  for (let i = 0; i <= recordLength; i++) {
    const blank = i === recordLength || body.every((l) => l[i] === ' ')
    if (!blank && start < 0) start = i
    if (blank && start >= 0) {
      columns.push({ name: `c${columns.length + 1}`, start: start + 1, length: i - start })
      start = -1
    }
  }
  const uniform = share === sample.length
  const questions: Question[] = [
    {
      property: '/options/columns',
      message:
        'a fixed-length file names no columns: rename c1, c2, … and split or merge columns where a cut is wrong (columns with no blank between them are not separated)',
    },
  ]
  if (!uniform) {
    questions.push({
      property: '/options/skipLines',
      message: `${sample.length - share} sampled line(s) are not ${recordLength} characters long; set skipLines, skipFooterLines or include so that only data lines are read`,
    })
  }
  return {
    options: { recordLength, columns },
    findings: [
      { property: '/options/recordLength', value: recordLength, confidence: uniform ? 1 : 0.6 },
      { property: '/options/columns', value: columns.length, confidence: 0.5 },
    ],
    questions,
  }
}

/** Whether a text sample should be proposed as fixed-length: equal-length lines that cut into at least two columns. */
export function readsAsFixedLength(lines: string[]): boolean {
  return looksFixedLength(lines) && (proposeFlr(lines).options['columns'] as unknown[]).length >= 2
}
