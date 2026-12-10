import type { JsonObject } from '@portara-io/core'

import { createReadStream } from 'node:fs'
import { SaxesParser } from 'saxes'

import type { FileRef } from '../plan.js'
import type { Finding, Question } from './tabular.js'

import { decodeStream } from '../decode.js'
import { FileParseError } from '../errors.js'
import { xmlDeclaredEncoding } from '../formats/xml.js'

export interface XmlProposal {
  /** Undefined when no element repeats: detection cannot tell what a record is. */
  options: JsonObject | undefined
  findings: Finding[]
  questions: Question[]
}

/** Characters of the document examined; the structure of a large export shows long before this. */
const SAMPLE_CHARS = 8_000_000

/**
 * The record path and the arrays of an XML file, from its structure alone:
 * the record is the shallowest element that repeats under one parent (the most
 * frequent on a tie); arrays are the elements that repeat under one parent
 * below it. No text of the file is kept.
 */
export async function proposeXml(file: FileRef): Promise<XmlProposal> {
  const encoding = (await xmlDeclaredEncoding(file.path)) ?? 'utf-8'
  const parser = new SaxesParser({ xmlns: true })
  const path: string[] = []
  /** Per open element: how many children of each name it has had so far. */
  const children: Map<string, number>[] = [new Map()]
  const counts = new Map<string, number>()
  const repeated = new Set<string>()
  // saxes's message quotes the text it choked on; only the position is kept.
  parser.on('error', () => {
    throw new FileParseError({
      file: file.name,
      row: 0,
      reason: `malformed XML at line ${parser.line}, column ${parser.column}`,
    })
  })
  parser.on('opentag', (tag) => {
    path.push(tag.local)
    const key = path.join('/')
    counts.set(key, (counts.get(key) ?? 0) + 1)
    const siblings = children[children.length - 1] as Map<string, number>
    const n = (siblings.get(tag.local) ?? 0) + 1
    siblings.set(tag.local, n)
    if (n === 2) repeated.add(key)
    children.push(new Map())
  })
  parser.on('closetag', () => {
    path.pop()
    children.pop()
  })
  let seen = 0
  for await (const chunk of decodeStream(createReadStream(file.path), encoding, file.name)) {
    parser.write(chunk)
    seen += chunk.length
    if (seen >= SAMPLE_CHARS) break
  }
  const depth = (p: string): number => p.split('/').length
  const ranked = [...repeated].sort(
    (a, b) =>
      depth(a) - depth(b) || (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || (a < b ? -1 : 1),
  )
  const records = ranked[0]
  if (records === undefined) {
    return {
      options: undefined,
      findings: [],
      questions: [
        {
          property: '/options/records',
          message:
            'no element repeats in the sample; set the path of the element that is one record',
        },
      ],
    }
  }
  const arrays = ranked
    .filter((p) => p.startsWith(`${records}/`))
    .map((p) => p.slice(records.length + 1))
    .sort()
  const others = ranked.filter((p) => p !== records && !p.startsWith(`${records}/`))
  const findings: Finding[] = [
    {
      property: '/options/records',
      value: records,
      confidence: others.length === 0 ? 1 : 0.7,
      ...(others.length === 0 ? {} : { alternatives: others }),
    },
  ]
  if (arrays.length > 0) {
    findings.push({ property: '/options/arrays', value: arrays, confidence: 1 })
  }
  return {
    options: { records, ...(arrays.length === 0 ? {} : { arrays }) },
    findings,
    questions: [],
  }
}
