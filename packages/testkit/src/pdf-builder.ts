export interface PdfText {
  /** Points from the left edge of the page. */
  x: number
  /** Points from the top edge of the page to the text baseline. */
  y: number
  /** Latin-1 text only: the builder uses the built-in Helvetica font. */
  text: string
  /** Font size in points. Default 10. */
  size?: number
}

export interface PdfPageSpec {
  texts: PdfText[]
  /** Default 595 × 842 (A4). */
  width?: number
  height?: number
  /** Page rotation in degrees. Default 0. */
  rotate?: number
}

const escapeText = (s: string): string => s.replace(/[\\()]/g, (c) => `\\${c}`)

/**
 * A minimal, uncompressed PDF with a text layer: one content stream per page,
 * every text drawn at its own position. For test fixtures only — no binary
 * PDF is ever committed.
 */
export function buildPdf(pages: PdfPageSpec[]): Uint8Array {
  const objects: string[] = []
  const add = (body: string): number => objects.push(body)
  const catalog = add('')
  const tree = add('')
  const font = add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  )
  const kids: number[] = []
  for (const p of pages) {
    const width = p.width ?? 595
    const height = p.height ?? 842
    const content = p.texts
      .map(
        (t) => `BT /F1 ${t.size ?? 10} Tf ${t.x} ${height - t.y} Td (${escapeText(t.text)}) Tj ET`,
      )
      .join('\n')
    const stream = add(
      `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    )
    kids.push(
      add(
        `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${width} ${height}] /Rotate ${p.rotate ?? 0} ` +
          `/Contents ${stream} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`,
      ),
    )
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`
  objects[tree - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'))
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = Buffer.byteLength(pdf, 'latin1')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(pdf, 'latin1'))
}
