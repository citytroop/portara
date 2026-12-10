import { describe, expect, it } from 'vitest'

import { pipelinePath } from '../src/connector-config.js'

describe('pipelinePath', () => {
  it('leaves /key and its children at the pipeline root', () => {
    expect(pipelinePath('/key')).toBe('/key')
    expect(pipelinePath('/key/fields')).toBe('/key/fields')
  })

  it('leaves /incremental and its children at the pipeline root', () => {
    expect(pipelinePath('/incremental')).toBe('/incremental')
    expect(pipelinePath('/incremental/cursorField')).toBe('/incremental/cursorField')
  })

  it('maps /schema errors to the pipeline root', () => {
    expect(pipelinePath('/schema/sampleRows')).toBe('/schema/sampleRows')
    expect(pipelinePath('/schemaX')).toBe('/source/schemaX')
  })

  it('nests everything else under /source, including a property that merely starts with "key"', () => {
    expect(pipelinePath('/keyFields')).toBe('/source/keyFields')
    expect(pipelinePath('/incrementalFoo')).toBe('/source/incrementalFoo')
    expect(pipelinePath('/baseUrl')).toBe('/source/baseUrl')
    expect(pipelinePath('')).toBe('/source')
  })
})
