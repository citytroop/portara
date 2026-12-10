import type {
  ConnectorManifest,
  Detection,
  DetectionFinding,
  DetectionQuestion,
  JsonObject,
} from '@portara-io/core'

/** A pre-fill question; `required: false` for an optional property the answer `null` declines. */
export type PrefillQuestion = DetectionQuestion & { required?: boolean }

/** What a draft starts from, in engine-config space. */
export interface Prefill {
  config: JsonObject
  findings: DetectionFinding[]
  questions: PrefillQuestion[]
  columns: string[]
  /** Why something could not be pre-filled; shown, never fatal. */
  notes: string[]
}

export const emptyPrefill = (): Prefill => ({
  config: {},
  findings: [],
  questions: [],
  columns: [],
  notes: [],
})

/**
 * A detection becomes the starting config of whichever engine was chosen: only
 * the properties that engine's schema admits are kept, `type` never (it is
 * `/source/type`), and a profile whose `format` enumerates the detected type
 * gets it set. The sample path is proposed at 0.5 so the user widens it to a glob.
 */
export function prefillFromDetection(d: Detection, manifest: ConnectorManifest): Prefill {
  const props =
    (manifest.configSchema['properties'] as Record<string, JsonObject> | undefined) ?? {}
  const config: JsonObject = {}
  for (const [k, v] of Object.entries(d.config)) {
    if (k === 'type') continue
    if (k in props) config[k] = structuredClone(v)
  }
  const format = props['format']
  const formats = format === undefined ? undefined : (format['enum'] as unknown[] | undefined)
  if (formats?.includes(d.type)) config['format'] = d.type
  const admitted = (p: string): boolean => {
    const head = p.split('/')[1] ?? ''
    return head in props
  }
  const findings = d.findings.filter((f) => admitted(f.property))
  const path = d.config['path']
  if (typeof path === 'string' && 'path' in props)
    findings.unshift({ property: '/path', value: path, confidence: 0.5 })
  const questions = d.questions.filter((q) => admitted(q.property))
  // M2 emits a pattern question only for a date column, so asking it settles the type.
  for (const q of questions) {
    const m = /^\/fields\/([^/]+)\/pattern$/.exec(q.property)
    if (m?.[1] === undefined) continue
    const name = m[1].replace(/~1/g, '/').replace(/~0/g, '~')
    const fields = config['fields']
    if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) continue
    const existing = fields[name]
    const cur =
      existing !== null && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}
    if (cur['type'] === undefined) fields[name] = { ...cur, type: 'date' }
  }
  return {
    config,
    findings,
    questions,
    columns: [...d.columns],
    notes: [],
  }
}
