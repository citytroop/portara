import type { JsonObject, PipelineConfig, SourceEngineModule } from '@portara-io/core'

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { engineConfigOf } from '../connector-config.js'
import { makeCliContext } from '../engine-context.js'

export interface TrialReject {
  row: number
  column?: string
  reason: string
}
export interface TrialReport {
  rows: number
  rejected: number
  distinctKeys: number
  rejects: TrialReject[]
  /** The first five mapped rows, for the terminal preview only; never serialized into --json. */
  preview: JsonObject[]
}

export interface TrialOptions {
  /** File sources: the sample file to read instead of `path`. */
  samplePath?: string
  sampleRows: number
  /** API sources: the real work dir, so the cache and budget apply. File sources get a temporary one. */
  workDir?: string
}

/**
 * Extract the draft against the sample with `onError: reject`, stop after
 * `sampleRows`, and report counts and value-free reject reasons (specs/draft-protocol.md, "Validation and the trial").
 */
export async function runTrial(
  mod: SourceEngineModule<unknown>,
  pipeline: PipelineConfig,
  opts: TrialOptions,
): Promise<TrialReport> {
  const configured = engineConfigOf(mod, pipeline)
  if (!configured.ok)
    throw new Error(`trial: ${configured.errors.map((e) => `${e.path} ${e.message}`).join('; ')}`)
  const config: JsonObject = configured.value
  const props =
    (mod.manifest.configSchema['properties'] as Record<string, unknown> | undefined) ?? {}
  if (opts.samplePath !== undefined) config['path'] = opts.samplePath
  if ('onError' in props) {
    config['onError'] = 'reject'
    config['maxRejects'] = opts.sampleRows
  }
  const temp =
    opts.workDir === undefined ? await mkdtemp(join(tmpdir(), 'portara-draft-trial-')) : undefined
  const ctx = makeCliContext(pipeline, { workDir: temp ?? (opts.workDir as string) })
  const report: TrialReport = { rows: 0, rejected: 0, distinctKeys: 0, rejects: [], preview: [] }
  const keys = new Set<string>()
  let created: Awaited<ReturnType<typeof mod.create>> | undefined
  try {
    const engine = await mod.create(config, ctx)
    created = engine
    const [stream] = await engine.discover()
    if (stream === undefined) return report
    const statsOf = (): { rows?: { rejected?: number }; rejectsPath?: string } | undefined =>
      (
        engine as { stats?: () => { rows?: { rejected?: number }; rejectsPath?: string } }
      ).stats?.call(engine)
    try {
      for await (const batch of engine.read(stream)) {
        for (const row of batch.rows) {
          report.rows++
          keys.add(row.meta.idempotencyKey)
          if (report.preview.length < 5) report.preview.push(row.payload)
        }
        // Accepted and rejected rows both count toward the cap.
        if (report.rows + (statsOf()?.rows?.rejected ?? 0) >= opts.sampleRows) break
      }
    } catch (err) {
      // `maxRejects` is the cap, so passing it means the sample is used up, not that the trial failed.
      if ((err as { name?: string }).name !== 'RejectLimitError') throw err
    }
    report.distinctKeys = keys.size
    const stats = statsOf()
    // The reject past the limit is written too; the report stops at the cap.
    report.rejected = Math.min(stats?.rows?.rejected ?? 0, opts.sampleRows)
    if (stats?.rejectsPath !== undefined) {
      const lines = (await readFile(stats.rejectsPath, 'utf8').catch(() => ''))
        .split('\n')
        .filter((l) => l !== '')
      report.rejects = lines.slice(0, Math.min(20, report.rejected)).map((l) => {
        const r = JSON.parse(l) as { row: number; column?: string; reason: string }
        return {
          row: r.row,
          ...(r.column === undefined ? {} : { column: r.column }),
          reason: r.reason,
        }
      })
    }
  } finally {
    await created?.close?.()
    if (temp !== undefined) await rm(temp, { recursive: true, force: true })
  }
  return report
}
