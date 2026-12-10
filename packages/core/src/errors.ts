/**
 * Stable machine-readable codes carried by core's error classes. A plugin
 * bundles its own copy of `@portara-io/core`, so `instanceof` cannot recognise its
 * errors across the boundary; the CLI reads `code` instead (see `errorCode`).
 */
export const ERROR_CODES = {
  destinationConfig: 'destination-config',
  destinationWrite: 'destination-write',
} as const

/** The string `code` of an error-like value, or undefined when it has none. */
export function errorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const code = (err as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}
