import type { ConnectorManifest, DetectedType, JsonValue } from '@portara-io/core'

import {
  emptyPrefill,
  type Prefill,
  prefillFromDetection,
  prefillFromSampleResponse,
} from '@portara-io/config-build'
import { detectFileConfig } from '@portara-io/connector-files'
import { readFile } from 'node:fs/promises'

const GENERIC_FILE = new Set(['csv', 'xlsx', 'json', 'flr', 'xml', 'pdf'])

export interface PrefillOptions {
  sample?: string
  sampleResponse?: string
  sampleRows: number
}

/** The CLI side of the pre-fill: it runs the engines' own detection and hands the result to config-build. */
export async function prefillFor(
  manifest: ConnectorManifest,
  opts: PrefillOptions,
): Promise<Prefill> {
  if (opts.sample !== undefined && manifest.interface === 'file') {
    const forced = GENERIC_FILE.has(manifest.id) ? { type: manifest.id as DetectedType } : {}
    const detection = await detectFileConfig(opts.sample, {
      ...forced,
      sampleRows: opts.sampleRows,
    })
    return prefillFromDetection(detection, manifest)
  }
  if (opts.sampleResponse !== undefined) {
    const text = await readFile(opts.sampleResponse, 'utf8')
    let doc: JsonValue
    try {
      doc = JSON.parse(text) as JsonValue
    } catch {
      // Not JSON: noted, and the interview proceeds without it.
      return { ...emptyPrefill(), notes: ['sample response: not JSON; nothing was pre-filled'] }
    }
    return prefillFromSampleResponse(doc)
  }
  return emptyPrefill()
}
