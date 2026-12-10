import { Command } from 'commander'
import { createRequire } from 'node:module'

import { authCommand, type AuthOptions } from './commands/auth.js'
import { connectorsListCommand, type ConnectorsListOptions } from './commands/connectors.js'
import { detectCommand, type DetectOptions } from './commands/detect.js'
import { draftCommand, type DraftOptions } from './commands/draft.js'
import { extractCommand, type ExtractOptions } from './commands/extract.js'
import { introspectCommand, type IntrospectOptions } from './commands/introspect.js'
import { loadCommand, type LoadOptions } from './commands/load.js'
import { pluginsListCommand, type PluginsListOptions } from './commands/plugins.js'
import { transformCommand, type TransformOptions } from './commands/transform.js'
import { validateCommand } from './commands/validate.js'

const pkg = createRequire(import.meta.url)('../package.json') as { version: string }

const CACHE_MODES = 'read-through | replay | record | off'

/** `--stream a --stream b`: repeatable, so a stream name never has to be comma-escaped. */
const collect = (value: string, previous: string[]): string[] => [...previous, value]

export interface ProgramOptions {
  /** When true, commander's own error text is suppressed (the caller emits JSON instead). */
  json?: boolean
}

export function buildProgram(opts: ProgramOptions = {}): Command {
  const program = new Command()
  program
    .name('portara')
    .description(
      'Portara — data migration and sync engine (M5: source engines, validate, extract, auth, detect, transform, load)',
    )
    .version(pkg.version)
    // Throw CommanderError instead of process.exit so bin.ts maps usage errors to EXIT.USAGE.
    .exitOverride()
    .configureOutput({
      writeErr: (str) => {
        if (!opts.json) process.stderr.write(str)
      },
    })

  program
    .command('validate')
    .description(
      'Validate a pipeline YAML against the published JSON Schema and ${env.*} references; loads the packages its plugins: names',
    )
    .argument('<file>', 'pipeline YAML file')
    .option('--json', 'machine-readable output')
    .action(async (file: string, options: { json?: boolean }) => {
      await validateCommand(file, options)
    })

  program
    .command('extract')
    .description('Extract a pipeline source into NDJSON — no destination, no state machine')
    .argument('<file>', 'pipeline YAML file')
    .requiredOption(
      '--out <path>',
      'output file (one stream), directory (several), or - for stdout',
    )
    .option('--stream <name>', 'stream to extract; repeat for several (default: all)', collect, [])
    .option(
      '--cursor-file <path>',
      'JSON { stream: cursor } read to resume and rewritten per stream',
    )
    .option('--cache <mode>', `override the connector cache mode: ${CACHE_MODES}`)
    .option(
      '--since <date|Nd>',
      "backfill: start every stream at this date (YYYY-MM-DD, ISO date-time or <N>d), ignoring the cursor file for the read; the cursor file is then rewritten with this run's end cursor",
    )
    .option('--work-dir <path>', 'state directory for caches and sessions (default .portara)')
    .option('--verbose', 'engine logs as JSON on stderr')
    .option('--json', 'machine-readable output')
    .action(async (file: string, options: ExtractOptions) => {
      await extractCommand(file, options)
    })

  program
    .command('transform')
    .description(
      'Apply the transforms: block (including llm-classify) to an extracted NDJSON stream — clean rows out, poison rows to the failed stream, key and meta untouched',
    )
    .argument('<file>', 'pipeline YAML file')
    .requiredOption('--in <path>', 'input NDJSON from extract, or - for stdin')
    .requiredOption('--out <path>', 'clean NDJSON output, or - for stdout')
    .option(
      '--failed <path>',
      'failed-stream NDJSON (default: <out>.failed.ndjson; failed.ndjson with --out -)',
    )
    .option(
      '--max-row-errors <n>',
      'abort after more than n failed rows (overrides exceptions.maxRowErrors)',
    )
    .option('--work-dir <path>', 'state directory (default .portara)')
    .option('--verbose', 'engine logs as JSON on stderr')
    .option('--json', 'machine-readable output')
    .action(async (file: string, options: TransformOptions) => {
      await transformCommand(file, options)
    })

  program
    .command('load')
    .description(
      'Record a clean NDJSON stream in the target: a database table or a file — merge is a true upsert on the idempotency key',
    )
    .argument('<file>', 'pipeline YAML file')
    .requiredOption('--in <path>', 'clean NDJSON from transform (or extract), or - for stdin')
    .option(
      '--failed <path>',
      'rejected-rows NDJSON (default: <in> with .ndjson → .load-failed.ndjson)',
    )
    .option('--dry-run', 'plan only: print the schema diff and the exact DDL, write nothing')
    .option(
      '--max-row-errors <n>',
      'abort after more than n rejected rows (overrides exceptions.maxRowErrors)',
    )
    .option('--work-dir <path>', 'state directory (default .portara)')
    .option('--verbose', 'engine logs as JSON on stderr')
    .option('--json', 'machine-readable output')
    .action(async (file: string, options: LoadOptions) => {
      await loadCommand(file, options)
    })

  program
    .command('detect')
    .description(
      'Examine a CSV, XLSX, JSON, fixed-length, XML or PDF file and propose the source block of a pipeline, with what it could not decide',
    )
    .argument('<file>', 'the file to examine')
    .option('--type <type>', 'csv | xlsx | json | flr | xml | pdf (default: detected)')
    .option('--sample-rows <n>', 'rows to sample for types (default 200)')
    .option('--json', 'machine-readable output')
    .action(async (file: string, options: DetectOptions) => {
      await detectCommand(file, options)
    })

  program
    .command('draft')
    .description(
      'Write a pipeline YAML by interview: questions from the connector manifest, pre-filled from a sample file or a saved API response, validated and tried before it is written',
    )
    .argument('[sample]', 'a sample file of the source (file engines)')
    .option('--type <id>', 'the engine or profile (see connectors list); asked when absent')
    .option('--sample-response <file>', 'a saved JSON response, for API engines')
    .option('--answers <file>', 'JSON { "<json-pointer>": answer } from a previous --json run')
    .option('--out <path>', 'where to write the YAML (default: stdout when complete)')
    .option('--all', 'ask optional properties too')
    .option('--trial', 'API engines: extract a sample through the cache after validation')
    .option('--no-trial', 'file engines: skip the trial extraction')
    .option('--sample-rows <n>', 'rows to sample and to try (default 200)')
    .option('--work-dir <path>', 'state directory for an API trial (default .portara)')
    .option(
      '--plugin <name>',
      'load engines from this plugin package; repeat for several',
      collect,
      [],
    )
    .option('--all-plugins', 'load every installed plugin (see plugins list)')
    .option('--json', 'machine-readable output; implies non-interactive')
    .action(async (sample: string | undefined, options: DraftOptions) => {
      await draftCommand(sample, options)
    })

  program
    .command('introspect')
    .description(
      'Profile a configured source into .portara/profiles/<sourceId>.json: fields, types, counts, masked shapes, candidate keys and cursors — never a value',
    )
    .argument('<file>', 'pipeline YAML file')
    .option('--stream <name>', 'stream to profile; repeat for several (default: all)', collect, [])
    .option('--sample-rows <n>', 'rows to read per stream (default 200)')
    .option(
      '--samples <n>',
      'also write up to n raw values per field to <sourceId>.samples.json, mode 0600 (default 0)',
    )
    .option('--cache <mode>', `override the connector cache mode: ${CACHE_MODES}`)
    .option(
      '--work-dir <path>',
      'state directory for caches, sessions and profiles (default .portara)',
    )
    .option('--out <path>', 'write the profile here instead of the work dir')
    .option('--verbose', 'engine logs as JSON on stderr')
    .option('--json', 'machine-readable output')
    .action(async (file: string, options: IntrospectOptions) => {
      await introspectCommand(file, options)
    })

  const auth = program
    .command('auth')
    .description("Run a connector's interactive consent flow, or report the stored session")
  auth
    .command('login', { isDefault: true })
    .description('Authorise this pipeline (the default: `portara auth <file>`)')
    .argument('<file>', 'pipeline YAML file')
    .option('--paste', 'paste the redirect URL instead of listening for it')
    .option('--port <n>', 'port to listen on for the redirect, when the flow can choose one')
    .option('--work-dir <path>', 'state directory for caches and sessions (default .portara)')
    .option('--json', 'machine-readable output')
    .action(async (file: string, options: AuthOptions) => {
      await authCommand(file, options, 'login')
    })
  auth
    .command('status')
    .description('Report the stored session: valid, expiring, expired, missing or not-required')
    .argument('<file>', 'pipeline YAML file')
    .option('--work-dir <path>', 'state directory for caches and sessions (default .portara)')
    .option('--json', 'machine-readable output')
    .action(async (file: string, options: AuthOptions) => {
      await authCommand(file, options, 'status')
    })

  const connectors = program.command('connectors').description('Inspect registered engines')
  connectors
    .command('list')
    .description('List connector manifests, each with its origin: builtin or a plugin package')
    .option(
      '--plugin <name>',
      'load engines from this plugin package; repeat for several',
      collect,
      [],
    )
    .option('--all-plugins', 'load every installed plugin (see plugins list)')
    .option('--json', 'machine-readable output')
    .action(async (options: ConnectorsListOptions) => {
      await connectorsListCommand(options)
    })

  const plugins = program.command('plugins').description('Inspect installed plugin packages')
  plugins
    .command('list')
    .description(
      'List installed plugins, found by the "portara": { "plugin": 1 } marker in node_modules — no plugin code runs',
    )
    .option('--check', 'load each plugin and report its engines or its errors; exit 1 if any fails')
    .option('--json', 'machine-readable output')
    .action(async (options: PluginsListOptions) => {
      await pluginsListCommand(options)
    })

  return program
}
