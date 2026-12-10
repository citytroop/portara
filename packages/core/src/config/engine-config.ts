import type { JsonObject } from '../types/json.js'
import type { ConnectorManifest } from '../types/manifest.js'
import type { PipelineConfig } from './types.js'

function declaresSchema(manifest: ConnectorManifest | undefined): boolean {
  const props = manifest?.configSchema['properties']
  return typeof props === 'object' && props !== null && !Array.isArray(props) && 'schema' in props
}

/**
 * The engine's own config, as `manifest.configSchema` describes it: the `source:`
 * block without the pipeline-level `id`/`type`, with the pipeline's `incremental:`
 * and `key:` blocks folded in — and `schema:` too, only when the manifest declares
 * a `schema` property (the file engines do; the REST engines do not). This is what
 * the CLI validates and what it passes to `SourceEngineModule.create()`.
 */
export function sourceEngineConfig(
  pipeline: PipelineConfig,
  manifest?: ConnectorManifest,
): JsonObject {
  const { id: _id, type: _type, ...rest } = pipeline.source
  return {
    ...structuredClone(rest),
    ...(pipeline.incremental === undefined ? {} : { incremental: { ...pipeline.incremental } }),
    ...(pipeline.key === undefined ? {} : { key: { ...pipeline.key } }),
    ...(pipeline.schema === undefined || !declaresSchema(manifest)
      ? {}
      : { schema: { ...pipeline.schema } }),
  }
}
