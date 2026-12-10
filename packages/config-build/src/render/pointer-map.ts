import { joinPointer, splitPointer } from '../pointer.js'

/** The pipeline-root blocks `sourceEngineConfig()` folds into the engine config. */
const ROOT_BLOCKS = new Set(['incremental', 'key', 'schema'])

/** Engine-config pointer → pipeline-document pointer. */
export function pipelinePointer(pointer: string): string {
  const [head] = splitPointer(pointer)
  return head !== undefined && ROOT_BLOCKS.has(head) ? pointer : `/source${pointer}`
}

/** Pipeline-document pointer → engine-config pointer; undefined for identity and other pipeline-only paths. */
export function enginePointer(pointer: string): string | undefined {
  const segs = splitPointer(pointer)
  const [head, second] = segs
  if (head === 'source') {
    if (second === 'id' || second === 'type') return undefined
    return joinPointer(segs.slice(1))
  }
  if (head !== undefined && ROOT_BLOCKS.has(head)) return pointer
  return undefined
}
