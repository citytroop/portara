import type {
  EngineContext,
  JsonObject,
  RowEnvelope,
  RowFailure,
  ValidationIssue,
} from '@portara-io/core'

import { compileValidator, escapePointer } from '@portara-io/core'

import type {
  BatchOutcome,
  CompiledStep,
  CompileOptions,
  CompileResult,
  StepTally,
  TransformPipeline,
} from './types.js'

import { transformCatalog } from './catalog.js'
import { buildDeriveStep } from './steps/derive.js'
import { buildFilterStep } from './steps/filter.js'
import { buildLlmClassifyStep } from './steps/llm-classify.js'
import { buildLookupStep } from './steps/lookup.js'
import { buildMapStep } from './steps/map.js'
import { buildRulesStep } from './steps/rules.js'
import { buildScriptStep } from './steps/script.js'
import { TransformContractError } from './types.js'

const validators = new Map(
  transformCatalog.map((d) => [d.kind, compileValidator(d.paramsSchema)] as const),
)

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Path segments (normalised: lower-cased, `_`, `-` and spaces removed) a model may never be sent: account identifiers and whole-record objects. */
export const FORBIDDEN_SEND_SEGMENTS: readonly string[] = [
  'iban',
  'bban',
  'account',
  'accountid',
  'accountnumber',
  'accountno',
  'card',
  'cardnumber',
  'pan',
  'maskedpan',
  'sortcode',
  'bic',
  'swift',
  'raw',
  'payload',
  'meta',
]

/** `account_number`, `Account-Number` and `account number` all become `accountnumber`. */
function normaliseSegment(seg: string): string {
  return seg.toLowerCase().replace(/[_\- ]/g, '')
}

function isForbiddenSend(path: string): boolean {
  return path
    .split('.')
    .some(
      (seg) => seg === '' || seg === '*' || FORBIDDEN_SEND_SEGMENTS.includes(normaliseSegment(seg)),
    )
}

/** Rules the params schema cannot express cleanly. */
function crossChecks(kind: string, value: unknown, base: string): ValidationIssue[] {
  const out: ValidationIssue[] = []
  if (kind === 'map' && isRecord(value)) {
    for (const [field, rule] of Object.entries(value)) {
      if (isRecord(rule) && 'expression' in rule && ('from' in rule || 'cast' in rule)) {
        out.push({
          path: `${base}/${escapePointer(field)}/expression`,
          message: 'expression cannot be combined with from or cast',
          keyword: 'exclusive',
        })
      }
    }
  }
  if (kind === 'lookup' && isRecord(value)) {
    if ('table' in value === 'file' in value) {
      out.push({
        path: base,
        message: 'exactly one of table and file is required',
        keyword: 'oneOf',
      })
    }
  }
  if (kind === 'llm-classify' && isRecord(value) && Array.isArray(value.send)) {
    value.send.forEach((field, j) => {
      if (typeof field === 'string' && isForbiddenSend(field)) {
        out.push({
          path: `${base}/send/${j}`,
          message: `send field "${field}" is never sent to a model`,
          keyword: 'forbidden',
        })
      }
    })
  }
  return out
}

/** Pure shape validation of a pipeline's `transforms:` list; issues are JSON-pointer addressed. */
export function checkTransforms(transforms: JsonObject[]): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  let openModeSteps = 0
  transforms.forEach((entry, i) => {
    const at = `/transforms/${i}`
    const keys = isRecord(entry) ? Object.keys(entry) : []
    if (keys.length !== 1) {
      issues.push({ path: at, message: 'must have exactly one step key', keyword: 'step' })
      return
    }
    const kind = keys[0] as string
    const validate = validators.get(kind)
    if (!validate) {
      const known = transformCatalog.map((d) => d.kind).join(', ')
      issues.push({
        path: at,
        message: `unknown step kind "${kind}" (known: ${known})`,
        keyword: 'step',
      })
      return
    }
    const base = `${at}/${kind}`
    const value = entry[kind]
    const res = validate(value)
    if (!res.ok) {
      for (const issue of res.errors) issues.push({ ...issue, path: `${base}${issue.path}` })
      return
    }
    issues.push(...crossChecks(kind, value, base))
    if (kind === 'llm-classify' && isRecord(value) && !('taxonomy' in value)) {
      openModeSteps += 1
      if (openModeSteps === 2) {
        issues.push({
          path: base,
          message:
            'only one llm-classify step may run without a taxonomy (both would write categories.discovered.yml)',
          keyword: 'open-mode',
        })
      }
    }
  })
  return issues
}

function assemble(steps: CompiledStep[]): TransformPipeline {
  return {
    steps,
    async apply(rows: RowEnvelope[], ctx: EngineContext): Promise<BatchOutcome> {
      let current = rows
      const failed: RowFailure[] = []
      const tallies: StepTally[] = []
      for (const step of steps) {
        const res = await step.apply(current, ctx)
        const dropped = current.length - res.ok.length - res.failed.length
        if (dropped < 0) {
          throw new TransformContractError(
            step.id,
            `returned ${res.ok.length + res.failed.length} rows for ${current.length} in`,
          )
        }
        tallies.push({
          id: step.id,
          kind: step.kind,
          in: current.length,
          ok: res.ok.length,
          failed: res.failed.length,
          dropped,
        })
        failed.push(...res.failed)
        current = res.ok
      }
      return { ok: current, failed, tallies }
    },
    async finish(ctx: EngineContext): Promise<void> {
      for (const step of steps) await step.finish?.(ctx)
    },
  }
}

/** Check, then build each step and assemble the pipeline. An empty list is the identity pipeline. */
export async function compileTransforms(
  transforms: JsonObject[],
  opts: CompileOptions,
): Promise<CompileResult> {
  const errors = checkTransforms(transforms)
  if (errors.length > 0) return { ok: false, errors }
  const steps: CompiledStep[] = []
  for (const [i, entry] of transforms.entries()) {
    const kind = Object.keys(entry)[0] ?? ''
    const at = `/transforms/${i}/${kind}`
    try {
      if (kind === 'map') {
        steps.push(buildMapStep(`${i}:map`, entry[kind] as JsonObject))
      } else if (kind === 'filter') {
        steps.push(buildFilterStep(`${i}:filter`, entry[kind] as string))
      } else if (kind === 'derive') {
        steps.push(buildDeriveStep(`${i}:derive`, entry[kind] as JsonObject))
      } else if (kind === 'lookup') {
        steps.push(await buildLookupStep(`${i}:lookup`, entry[kind] as JsonObject, opts))
      } else if (kind === 'rules') {
        const params = entry[kind]
        if (params !== undefined) {
          steps.push(await buildRulesStep(`${i}:rules`, params, opts))
        }
      } else if (kind === 'script') {
        steps.push(await buildScriptStep(`${i}:script`, entry[kind] as string, opts))
      } else if (kind === 'llm-classify') {
        steps.push(await buildLlmClassifyStep(`${i}:llm-classify`, entry[kind] as never, opts))
      }
    } catch (e) {
      errors.push({
        path: at,
        message: e instanceof Error ? e.message : String(e),
        keyword: 'step',
      })
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, pipeline: assemble(steps) }
}
