export interface EmitOptions {
  /** One line instead of an indented document — for a stream that also carries log lines. */
  compact?: boolean
}

/** Every command prints either one JSON document (`--json`) or human text. */
export function emitTo(
  stream: NodeJS.WriteStream,
  json: boolean,
  data: unknown,
  human: () => string,
  opts: EmitOptions = {},
): void {
  const text = json
    ? opts.compact === true
      ? JSON.stringify(data)
      : JSON.stringify(data, null, 2)
    : human()
  stream.write(text + '\n')
}

/** The default destination: stdout. `extract --out -` sends its report to stderr instead. */
export function emit(json: boolean, data: unknown, human: () => string): void {
  emitTo(process.stdout, json, data, human)
}

export function setExit(code: number): void {
  // exitCode (not process.exit) so stdout is flushed before the process ends.
  process.exitCode = code
}
