import type { JsonObject, JsonValue } from '@portara-io/core'

import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { SaxesParser, type SaxesTagNS } from 'saxes'

import type { ParseFailure } from '../errors.js'
import type { FileRef, FormatSpec, RawRecord } from '../plan.js'

import { decodeStream } from '../decode.js'
import { FileParseError } from '../errors.js'

type XmlSpec = Extract<FormatSpec, { kind: 'xml' }>

const XSI = 'http://www.w3.org/2001/XMLSchema-instance'
const DECLARED_ENCODING = /^<\?xml[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/

/** The encoding the file's own XML declaration names, or undefined. A BOM is handled by the decoder. */
export async function xmlDeclaredEncoding(path: string): Promise<string | undefined> {
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.alloc(256)
    const { bytesRead } = await fh.read(buf, 0, 256, 0)
    const head = buf.subarray(0, bytesRead).toString('latin1').replace(/^ï»¿/, '')
    return DECLARED_ENCODING.exec(head)?.[1]?.toLowerCase()
  } finally {
    await fh.close()
  }
}

interface Frame {
  /** Path from the record element, `/`-separated; '' for the record itself. */
  rel: string
  /** Where this element's own value goes in `container`. */
  key: string
  container: JsonObject
  /** Where children put their fields, the keys already used there, and the prefix they get. */
  childContainer: JsonObject
  childSeen: Set<string>
  childPrefix: string
  text: string
  hasChild: boolean
  /** The record element or an `arrays` item: it owns `childContainer`. */
  item: boolean
  nil: boolean
}

/**
 * Records of an XML file: every element at `spec.records` is one record,
 * flattened to dotted names (`Customer.City`, `Total.@Ccy`); paths listed in
 * `spec.arrays` become lists. Read as a stream, one record in memory at a
 * time. Row-level failures are yielded with the record's 1-based index;
 * malformed XML, entity declarations and an oversized record throw.
 */
export async function* xmlRecords(
  file: FileRef,
  spec: XmlSpec,
): AsyncIterable<RawRecord | ParseFailure> {
  const recPath = spec.records.split('/').filter((p) => p !== '')
  const arrays = new Set(spec.arrays)
  const nulls = new Set(spec.nullTokens)
  const encoding = spec.encoding ?? (await xmlDeclaredEncoding(file.path)) ?? 'utf-8'
  const parser = new SaxesParser({ xmlns: true })
  const path: string[] = []
  const stack: Frame[] = []
  const ready: (RawRecord | ParseFailure)[] = []
  let record: JsonObject = {}
  let failed: string | undefined
  let count = 0
  let size = 0
  let deepest = 0
  // An element was opened as a direct child of the records path's parent (record or not).
  let parentHadElementChildren = false

  const structural = (reason: string): FileParseError =>
    new FileParseError({ file: file.name, row: count, reason })
  const grow = (n: number): void => {
    size += n
    if (size > spec.maxRecordBytes) {
      throw structural(
        `a record exceeds maxRecordBytes (${spec.maxRecordBytes}); check that options.records names the repeated element`,
      )
    }
  }
  const valueOf = (text: string, nil: boolean): JsonValue =>
    nil || text === '' || nulls.has(text) ? null : text
  const attributesOf = (tag: SaxesTagNS): { name: string; value: string }[] =>
    Object.values(tag.attributes)
      .filter((a) => a.prefix !== 'xmlns' && a.name !== 'xmlns' && a.uri !== XSI)
      .map((a) => ({ name: `@${a.local}`, value: a.value }))
  const sameNameAttribute = (tag: SaxesTagNS, where: string): string | undefined => {
    const seen = new Set<string>()
    for (const a of attributesOf(tag)) {
      if (seen.has(a.name)) {
        return `attributes with the same name "${a.name.slice(1)}" on "${where}"`
      }
      seen.add(a.name)
    }
    return undefined
  }
  const isNil = (tag: SaxesTagNS): boolean =>
    Object.values(tag.attributes).some(
      (a) => a.uri === XSI && a.local === 'nil' && (a.value === 'true' || a.value === '1'),
    )

  // saxes's message quotes the text it choked on; only the position is kept.
  parser.on('error', () => {
    throw structural(`malformed XML at line ${parser.line}, column ${parser.column}`)
  })
  parser.on('doctype', (d) => {
    if (/<!ENTITY/i.test(d)) {
      throw structural('the DOCTYPE declares entities; they are never expanded')
    }
  })
  parser.on('opentag', (tag) => {
    path.push(tag.local)
    const top = stack[stack.length - 1]
    if (top === undefined) {
      if (
        recPath.length > 1 &&
        path.length === recPath.length &&
        path.slice(0, -1).every((p, i) => p === recPath[i])
      ) {
        parentHadElementChildren = true
      }
      const matches = path.length <= recPath.length && path.every((p, i) => p === recPath[i])
      if (!matches) return
      deepest = Math.max(deepest, path.length)
      if (path.length < recPath.length) return
      count++
      record = {}
      failed = sameNameAttribute(tag, recPath.join('/'))
      size = 0
      for (const a of attributesOf(tag)) record[a.name] = a.value
      stack.push({
        rel: '',
        key: '',
        container: record,
        childContainer: record,
        childSeen: new Set(),
        childPrefix: '',
        text: '',
        hasChild: false,
        item: true,
        nil: isNil(tag),
      })
      return
    }
    grow(tag.name.length)
    top.hasChild = true
    const rel = top.rel === '' ? tag.local : `${top.rel}/${tag.local}`
    const key = top.childPrefix + tag.local
    const frame = {
      rel,
      key,
      container: top.childContainer,
      text: '',
      hasChild: false,
      nil: isNil(tag),
    }
    failed ??= sameNameAttribute(tag, rel)
    if (arrays.has(rel)) {
      top.childContainer[key] ??= []
      const item: JsonObject = {}
      for (const a of attributesOf(tag)) item[a.name] = a.value
      stack.push({
        ...frame,
        childContainer: item,
        childSeen: new Set(),
        childPrefix: '',
        item: true,
      })
      return
    }
    if (top.childSeen.has(key)) {
      failed ??= `element "${rel}" repeats; list it under options.arrays`
    }
    top.childSeen.add(key)
    for (const a of attributesOf(tag)) top.childContainer[`${key}.${a.name}`] = a.value
    stack.push({
      ...frame,
      childContainer: top.childContainer,
      childSeen: top.childSeen,
      childPrefix: `${key}.`,
      item: false,
    })
  })
  const onText = (t: string): void => {
    const top = stack[stack.length - 1]
    if (top === undefined) return
    grow(t.length)
    top.text += t
  }
  parser.on('text', onText)
  parser.on('cdata', onText)
  parser.on('closetag', () => {
    path.pop()
    const frame = stack.pop()
    if (frame === undefined) return
    const text = frame.text.trim()
    if (frame.hasChild && text !== '') {
      failed ??= `text mixed with child elements in "${frame.rel === '' ? recPath.join('/') : frame.rel}"`
    }
    if (stack.length === 0) {
      if (!frame.hasChild && text !== '') record['#text'] = text
      ready.push(
        failed === undefined
          ? { values: record, file, row: count }
          : { file: file.name, row: count, reason: failed },
      )
      return
    }
    if (frame.item) {
      const item = frame.childContainer
      const list = frame.container[frame.key] as JsonValue[]
      if (!frame.hasChild && Object.keys(item).length === 0) {
        list.push(valueOf(text, frame.nil))
      } else {
        if (!frame.hasChild && text !== '') item['#text'] = text
        list.push(item)
      }
      return
    }
    if (!frame.hasChild) frame.container[frame.key] = valueOf(text, frame.nil)
  })

  for await (const chunk of decodeStream(createReadStream(file.path), encoding, file.name)) {
    parser.write(chunk)
    while (ready.length > 0) yield ready.shift() as RawRecord | ParseFailure
  }
  parser.close()
  while (ready.length > 0) yield ready.shift() as RawRecord | ParseFailure
  if (deepest < Math.max(1, recPath.length - 1)) {
    throw new FileParseError({
      file: file.name,
      row: 0,
      reason: `no element at options.records "${spec.records}"`,
    })
  }
  if (count === 0 && parentHadElementChildren) {
    // A mistyped path must not mark the file as read: an empty parent has no element children at all.
    throw new FileParseError({
      file: file.name,
      row: 0,
      reason: `no "${recPath[recPath.length - 1]}" element under "${recPath.slice(0, -1).join('/')}", which has other child elements; check options.records`,
    })
  }
}
