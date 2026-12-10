import { type Detection, detectFileConfig } from '@portara-io/connector-files'
import { stringify } from 'yaml'

import { classifyEngineError } from '../engine-errors.js'
import { EXIT } from '../exit-codes.js'
import { emit, setExit } from '../output.js'

export interface DetectOptions {
  type?: 'csv' | 'xlsx' | 'json' | 'flr' | 'xml' | 'pdf'
  sampleRows?: string
  json?: boolean
}

export interface DetectReport extends Partial<Detection> {
  ok: boolean
  errors?: { path: string; message: string; keyword: string }[]
}

/** The human rendering: a pasteable source block, then what detection is sure of and what it needs to be told. */
export function formatDetection(result: Detection): string {
  const yamlBlock = stringify({ source: { id: '<your-source-id>', ...result.config } }).trimEnd()
  const findings = result.findings.map(
    (f) =>
      `  ${f.property.padEnd(28)} ${JSON.stringify(f.value)}  (confidence ${f.confidence}${
        f.alternatives === undefined || f.alternatives.length === 0
          ? ''
          : `, alternatives ${JSON.stringify(f.alternatives)}`
      })`,
  )
  const questions = result.questions.map(
    (q) =>
      `  ${q.property.padEnd(28)} ${q.message}${
        q.options === undefined ? '' : `  options: ${JSON.stringify(q.options)}`
      }`,
  )
  return [
    `# proposed source block (${result.type})`,
    yamlBlock,
    '',
    'findings:',
    ...findings,
    '',
    questions.length === 0 ? 'questions: none' : 'questions:',
    ...questions,
  ].join('\n')
}

/** `portara detect <file>` — propose the source block of a pipeline; never prints a sample value. */
export async function detectCommand(file: string, opts: DetectOptions): Promise<void> {
  const json = opts.json ?? false
  let result: Detection
  try {
    result = await detectFileConfig(file, {
      ...(opts.type === undefined ? {} : { type: opts.type }),
      ...(opts.sampleRows === undefined ? {} : { sampleRows: Number(opts.sampleRows) }),
    })
  } catch (err) {
    const { code, issue } = classifyEngineError(err)
    const report: DetectReport = {
      ok: false,
      errors: [{ path: issue.path, message: issue.message, keyword: issue.keyword ?? 'error' }],
    }
    emit(json, report, () => `✖ ${file}: ${issue.message}`)
    setExit(code === EXIT.AUTH ? EXIT.ERROR : code)
    return
  }
  const report: DetectReport = { ok: true, ...result }
  emit(json, report, () => formatDetection(result))
  setExit(EXIT.OK)
}
