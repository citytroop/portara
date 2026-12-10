import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { FileRef, FormatSpec } from '../src/plan.js'

import { xmlRecords } from '../src/formats/xml.js'
import { dirWith } from './helpers/run.js'

type XmlSpec = Extract<FormatSpec, { kind: 'xml' }>

const base: XmlSpec = {
  kind: 'xml',
  records: 'Orders/Order',
  arrays: [],
  nullTokens: [''],
  maxRecordBytes: 1_048_576,
}

async function all(body: string | Uint8Array, spec: XmlSpec = base): Promise<unknown[]> {
  const d = dirWith({ 'a.xml': body })
  const file: FileRef = { name: 'a.xml', path: join(d, 'a.xml'), size: 0, mtime: '', hash: '' }
  const out: unknown[] = []
  for await (const r of xmlRecords(file, spec)) {
    out.push('values' in r ? r.values : { fail: r.row, reason: r.reason })
  }
  return out
}

describe('xmlRecords', () => {
  it('flattens a record: text, attributes, nested elements, nil, CDATA, declared arrays', async () => {
    const doc = `<?xml version="1.0"?>
<Orders xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Order id="7">
    <Total Ccy="EUR">12.30</Total>
    <Customer><Name> Ada </Name><City>Athens</City></Customer>
    <Note/><Gone xsi:nil="true">x</Gone><Memo><![CDATA[a <b> c]]></Memo>
    <Lines><Line no="1"><Sku>A</Sku><Qty>2</Qty></Line><Line no="2"><Sku>B</Sku></Line></Lines>
    <Tags><Tag>x</Tag><Tag lang="en">y</Tag><Tag/></Tags>
  </Order>
  <Order id="8"><Total>1</Total><Total>2</Total></Order>
  <Order id="9">loose<Total>1</Total></Order>
  <Order>only text</Order>
</Orders>`
    expect(await all(doc, { ...base, arrays: ['Lines/Line', 'Tags/Tag'] })).toEqual([
      {
        '@id': '7',
        Total: '12.30',
        'Total.@Ccy': 'EUR',
        'Customer.Name': 'Ada',
        'Customer.City': 'Athens',
        Note: null,
        Gone: null,
        Memo: 'a <b> c',
        'Lines.Line': [
          { '@no': '1', Sku: 'A', Qty: '2' },
          { '@no': '2', Sku: 'B' },
        ],
        'Tags.Tag': ['x', { '@lang': 'en', '#text': 'y' }, null],
      },
      { fail: 2, reason: 'element "Total" repeats; list it under options.arrays' },
      { fail: 3, reason: 'text mixed with child elements in "Orders/Order"' },
      { '#text': 'only text' },
    ])
  })
  it('matches names without their prefix and takes the encoding from the XML declaration', async () => {
    const doc = Buffer.concat([
      Buffer.from(
        '<?xml version="1.0" encoding="windows-1253"?><o:Orders xmlns:o="urn:o"><o:Order><o:City>',
      ),
      Buffer.from([0xc1, 0xe8, 0xde, 0xed, 0xe1]),
      Buffer.from('</o:City></o:Order></o:Orders>'),
    ])
    expect(await all(doc)).toEqual([{ City: 'Αθήνα' }])
  })
  it('xml: default namespace', async () => {
    const doc =
      '<Orders xmlns="urn:x"><Order xmlns:k="urn:k" k:ref="r1"><Id>1</Id></Order></Orders>'
    expect(await all(doc)).toEqual([{ '@ref': 'r1', Id: '1' }])
  })
  it('xml: a parent with no records is an empty file; a missing parent is an error', async () => {
    expect(await all('<Orders/>')).toEqual([])
    await expect(all('<Other><Order/></Other>')).rejects.toMatchObject({
      name: 'FileParseError',
      reason: 'no element at options.records "Orders/Order"',
    })
  })
  it('xml: a parent with only whitespace is an empty file; a parent whose children are all other elements is an error', async () => {
    expect(await all('<Orders>  </Orders>')).toEqual([])
    await expect(all('<Orders><Ordr/></Orders>')).rejects.toMatchObject({
      name: 'FileParseError',
      reason:
        'no "Order" element under "Orders", which has other child elements; check options.records',
    })
    expect(await all('<Orders><Note/><Order><Id>1</Id></Order></Orders>')).toEqual([{ Id: '1' }])
  })
  it('xml: two attributes with one local name in two namespaces fail the record', async () => {
    const doc =
      '<Orders xmlns:a="urn:a" xmlns:b="urn:b"><Order a:id="1" b:id="2"/><Order><Total a:c="1" b:c="2">3</Total></Order><Order id="3"/></Orders>'
    expect(await all(doc)).toEqual([
      { fail: 1, reason: 'attributes with the same name "id" on "Orders/Order"' },
      { fail: 2, reason: 'attributes with the same name "c" on "Total"' },
      { '@id': '3' },
    ])
  })
  it('fails closed on malformed XML, entity declarations and an oversized record', async () => {
    await expect(all('<Orders><Order></Orders>')).rejects.toMatchObject({ name: 'FileParseError' })
    await expect(
      all('<!DOCTYPE Orders [<!ENTITY x "y">]><Orders><Order>&x;</Order></Orders>'),
    ).rejects.toMatchObject({ name: 'FileParseError', reason: expect.stringContaining('entities') })
    await expect(
      all(`<Orders><Order><A>${'x'.repeat(200)}</A></Order></Orders>`, {
        ...base,
        maxRecordBytes: 100,
      }),
    ).rejects.toMatchObject({ reason: expect.stringContaining('maxRecordBytes') })
  })
  it('a one-segment path makes the root the record; arrays may nest', async () => {
    expect(await all('<Doc><A>1</A></Doc>', { ...base, records: 'Doc' })).toEqual([{ A: '1' }])
    expect(
      await all('<R><S><E><L><I><S2>a</S2><S2>b</S2></I></L></E></S></R>', {
        ...base,
        records: 'R/S/E',
        arrays: ['L/I', 'L/I/S2'],
      }),
    ).toEqual([{ 'L.I': [{ S2: ['a', 'b'] }] }])
  })
  it('streams: records split across read chunks come out whole', async () => {
    const many =
      '<Orders>' +
      Array.from({ length: 50_000 }, (_, i) => `<Order><Id>${i}</Id></Order>`).join('') +
      '</Orders>'
    const out = await all(many)
    expect(out).toHaveLength(50_000)
    expect(out[49_999]).toEqual({ Id: '49999' })
  })
})
