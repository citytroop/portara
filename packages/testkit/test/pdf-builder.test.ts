import { describe, expect, it } from 'vitest'

import { buildPdf } from '../src/pdf-builder.js'

describe('buildPdf', () => {
  const bytes = buildPdf([
    {
      texts: [
        { x: 40, y: 100, text: 'Date' },
        { x: 100, y: 100, text: 'A (B) \\ C' },
      ],
    },
    { texts: [], rotate: 90 },
  ])
  const pdf = Buffer.from(bytes).toString('latin1')

  it('is a PDF with one page object per page', () => {
    expect(pdf.startsWith('%PDF-1.4\n')).toBe(true)
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true)
    expect(pdf).toContain('/Count 2')
    expect(pdf.match(/\/Type \/Page /g)).toHaveLength(2)
    expect(pdf).toContain('/Rotate 90')
  })
  it('places text from the top of the page and escapes parentheses and backslashes', () => {
    // A4 is 842 points high: y 100 from the top is 742 from the bottom.
    expect(pdf).toContain('BT /F1 10 Tf 40 742 Td (Date) Tj ET')
    expect(pdf).toContain('(A \\(B\\) \\\\ C)')
  })
  it('has a cross-reference table whose every offset points at its object', () => {
    const xref = Number(/startxref\n(\d+)\n/.exec(pdf)?.[1])
    expect(pdf.slice(xref, xref + 4)).toBe('xref')
    const offsets = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]))
    expect(offsets.length).toBeGreaterThan(0)
    offsets.forEach((offset, i) => {
      expect(pdf.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`)
    })
  })
})
