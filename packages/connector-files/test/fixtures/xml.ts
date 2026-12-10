import type { XmlConfig } from '../../src/config.js'

export interface XmlCase {
  name: string
  file: string | Uint8Array
  config: Omit<XmlConfig, 'path'>
}

export const xmlCases: XmlCase[] = [
  {
    name: '01-attributes-nested-arrays',
    file: `<Orders>
  <Order id="7"><Date>2026-02-01</Date><Total Ccy="EUR">12.30</Total>
    <Customer><Name>Ada</Name></Customer>
    <Lines><Line no="1"><Sku>A</Sku></Line><Line no="2"><Sku>B</Sku></Line></Lines></Order>
  <Order id="8"><Date>2026-02-02</Date><Total Ccy="EUR">3.00</Total>
    <Customer><Name>Grace</Name></Customer></Order>
</Orders>`,
    config: {
      options: { records: 'Orders/Order', arrays: ['Lines/Line'] },
      fields: { Total: { type: 'decimal' }, Date: { type: 'date' } },
      key: { fields: ['@id'] },
    },
  },
  {
    name: '02-namespaces-declared-encoding',
    file: Buffer.concat([
      Buffer.from(
        '<?xml version="1.0" encoding="windows-1253"?><o:Orders xmlns:o="urn:o"><o:Order><o:Id>1</o:Id><o:City>',
      ),
      Buffer.from([0xc1, 0xe8, 0xde, 0xed, 0xe1]),
      Buffer.from('</o:City></o:Order><o:Order><o:Id>2</o:Id></o:Order></o:Orders>'),
    ]),
    config: {
      options: { records: 'Orders/Order' },
      fields: { Id: { type: 'integer' } },
      fieldMap: { id: 'Id', city: 'City' },
    },
  },
  {
    name: '03-undeclared-repeat-reject',
    file: '<Orders><Order><Id>1</Id></Order><Order><Id>2</Id><Id>3</Id></Order></Orders>',
    config: { options: { records: 'Orders/Order' }, onError: 'reject' },
  },
]
