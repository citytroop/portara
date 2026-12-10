import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildLookupStep } from '../src/steps/lookup.js'
import { ctx, row } from './helpers.js'

const BOM = '﻿'
const fixtures = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'lookup-'))
  await writeFile(
    join(dir, 'categories.csv'),
    `${BOM}merchant,category\n"TESCO, LONDON",groceries\nEFKA,taxes\n`,
  )
  await writeFile(join(dir, 'dup.csv'), 'k,v\na,1\na,2\n')
  await writeFile(join(dir, 'three.csv'), 'a,b,c\n1,2,3\n')
  return dir
}

describe('lookup', () => {
  it('inline table hit and keep-on-miss', async () => {
    const step = await buildLookupStep(
      '3:lookup',
      { field: 'merchant', into: 'category', table: { TESCO: 'groceries' } },
      { baseDir: '.' },
    )
    const out = await step.apply(
      [row({ merchant: 'TESCO' }, 'a'), row({ merchant: 'OTHER' }, 'b')],
      ctx,
    )
    expect(out.ok[0]?.payload['category']).toBe('groceries')
    expect(out.ok[1]?.payload).toEqual({ merchant: 'OTHER' })
  })
  it('CSV with BOM and quoted commas, named columns', async () => {
    const dir = await fixtures()
    const step = await buildLookupStep(
      '3:lookup',
      {
        field: 'merchant',
        into: 'category',
        file: 'categories.csv',
        columns: { key: 'merchant', value: 'category' },
        onMiss: 'null',
      },
      { baseDir: dir },
    )
    const out = await step.apply(
      [row({ merchant: 'TESCO, LONDON' }, 'a'), row({ merchant: 'X' }, 'b')],
      ctx,
    )
    expect(out.ok[0]?.payload['category']).toBe('groceries')
    expect(out.ok[1]?.payload['category']).toBeNull()
  })
  it('a duplicate key is a compile error naming key and line, not last-wins', async () => {
    const dir = await fixtures()
    const attempt = buildLookupStep('3:lookup', { field: 'k', file: 'dup.csv' }, { baseDir: dir })
    await expect(attempt).rejects.toThrow(/duplicate key "a".*line 3/i)
    await expect(attempt).rejects.not.toThrow(/\b2\b/) // never the value column
  })
  it('without columns the file must have exactly two columns; missing named column errors', async () => {
    const dir = await fixtures()
    await expect(
      buildLookupStep('3:lookup', { field: 'a', file: 'three.csv' }, { baseDir: dir }),
    ).rejects.toThrow(/exactly two/i)
    await expect(
      buildLookupStep(
        '3:lookup',
        { field: 'a', file: 'three.csv', columns: { key: 'a', value: 'zz' } },
        { baseDir: dir },
      ),
    ).rejects.toThrow(/zz/)
  })
  it('onMiss fail poisons the row', async () => {
    const step = await buildLookupStep(
      '3:lookup',
      { field: 'm', table: { a: 1 }, onMiss: 'fail' },
      { baseDir: '.' },
    )
    const out = await step.apply([row({ m: 'zzz' })], ctx)
    expect(out.failed[0]).toMatchObject({ errorClass: 'terminal', stepId: '3:lookup' })
    expect(out.failed[0]?.message).toBe('lookup miss on m')
  })
  it('null and absent fields are misses; default wins over onMiss', async () => {
    const step = await buildLookupStep(
      '3:lookup',
      { field: 'm', table: { null: 'bad', undefined: 'bad' }, default: 'dflt', onMiss: 'fail' },
      { baseDir: '.' },
    )
    const out = await step.apply([row({ m: null }), row({})], ctx)
    expect(out.failed).toEqual([])
    expect(out.ok.map((r) => r.payload['m'])).toEqual(['dflt', 'dflt'])
  })
  it('an awkward field name works end to end', async () => {
    const step = await buildLookupStep(
      '3:lookup',
      { field: 'Amount GBP', into: 'band', table: { '5': 'small' } },
      { baseDir: '.' },
    )
    const out = await step.apply([row({ 'Amount GBP': 5 })], ctx)
    expect(out.ok[0]?.payload['band']).toBe('small')
  })
})
