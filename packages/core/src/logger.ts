import type { Logger } from './types/engine.js'
import type { JsonObject } from './types/json.js'

export const noopLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

/** One JSON object per line on stderr — the format unattended runs (cron, n8n) are wired to. */
export function jsonLogger(
  write: (line: string) => void = (line) => process.stderr.write(line + '\n'),
  now: () => Date = () => new Date(),
): Logger {
  const emit = (level: string, msg: string, fields?: JsonObject) =>
    write(JSON.stringify({ ts: now().toISOString(), level, msg, ...fields }))
  return {
    debug: (msg, fields) => emit('debug', msg, fields),
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
  }
}
