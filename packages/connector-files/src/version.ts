import { createRequire } from 'node:module'

/**
 * The package version the manifest reports. It must be read from a module that
 * sits one level below the package root in both layouts — `src/version.ts` and
 * the bundled `dist/index.js` — because tsdown inlines this file into the
 * bundle and `import.meta.url` then points at `dist/`. A deeper source file
 * would resolve `../package.json` outside the package once bundled.
 */
export const packageVersion = (
  createRequire(import.meta.url)('../package.json') as { version: string }
).version
