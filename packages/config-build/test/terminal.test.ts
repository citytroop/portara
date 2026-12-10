import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'

import type { Question } from '../src/interview/question.js'

import { askOnTerminal } from '../src/interview/terminal.js'

async function run(
  questions: Question[],
  lines: string[],
): Promise<{ answers: Record<string, unknown>; out: string }> {
  const input = new PassThrough()
  const output = new PassThrough()
  let out = ''
  output.on('data', (c: Buffer) => (out += c.toString()))
  const p = askOnTerminal(questions, { input, output })
  input.end(lines.map((l) => `${l}\n`).join(''))
  return { answers: await p, out }
}

describe('askOnTerminal', () => {
  it('text with default: empty line takes the default; number and boolean are parsed', async () => {
    const { answers } = await run(
      [
        {
          property: '/pipeline',
          message: 'Pipeline name',
          kind: 'text',
          default: 'jan',
          required: true,
          group: 'identity',
        },
        {
          property: '/source/options/headerRow',
          message: 'Header row',
          kind: 'number',
          required: true,
          group: 'source',
        },
        {
          property: '/source/streams/1',
          message: 'add another?',
          kind: 'boolean',
          default: false,
          required: false,
          group: 'streams',
        },
      ],
      ['', '7', 'y'],
    )
    expect(answers).toEqual({
      '/pipeline': 'jan',
      '/source/options/headerRow': 7,
      '/source/streams/1': true,
    })
  })
  it('choice by number or by value; an optional question skipped with an empty line gives no answer', async () => {
    const { answers, out } = await run(
      [
        {
          property: '/source/fields/Date/pattern',
          message: 'date pattern',
          kind: 'choice',
          options: [{ value: 'dd/MM/yyyy' }, { value: 'MM/dd/yyyy' }],
          required: true,
          group: 'fields',
        },
        {
          property: '/source/auth/strategy',
          message: 'auth',
          kind: 'choice',
          options: [{ value: 'none', description: 'No auth.' }, { value: 'bearer' }],
          required: true,
          group: 'auth',
        },
        { property: '/source/opt', message: 'opt', kind: 'text', required: false, group: 'source' },
      ],
      ['2', 'bearer', ''],
    )
    expect(answers).toEqual({
      '/source/fields/Date/pattern': 'MM/dd/yyyy',
      '/source/auth/strategy': 'bearer',
    })
    expect(out).toContain('1) dd/MM/yyyy')
    expect(out).toContain('No auth.')
  })
  it('an optional choice skipped with an empty line is declined with null', async () => {
    const { answers } = await run(
      [
        {
          property: '/incremental/cursorField',
          message: 'cursor',
          kind: 'choice',
          options: [{ value: 'updated_at' }],
          required: false,
          group: 'incremental',
        },
      ],
      [''],
    )
    expect(answers).toEqual({ '/incremental/cursorField': null })
  })
  it('shows an object-valued option as JSON and answers with the object', async () => {
    const { answers, out } = await run(
      [
        {
          property: '/source/fields/Amount',
          message: 'decimal?',
          kind: 'choice',
          options: [{ value: { type: 'decimal', decimalSeparator: ',' } }, { value: 'string' }],
          required: true,
          group: 'fields',
        },
      ],
      ['1'],
    )
    expect(answers['/source/fields/Amount']).toEqual({ type: 'decimal', decimalSeparator: ',' })
    expect(out).toContain('{"type":"decimal","decimalSeparator":","}')
    expect(out).not.toContain('[object Object]')
  })

  it('secret asks for ${env.NAME}, re-asks anything else; columns takes numbers or names', async () => {
    const { answers, out } = await run(
      [
        {
          property: '/source/auth/token',
          message:
            'token — write the name of the environment variable that holds it, as ${env.NAME}; the value itself is never written to the recipe.',
          kind: 'secret',
          required: true,
          group: 'auth',
        },
        {
          property: '/key/fields',
          message: 'key',
          kind: 'columns',
          options: [{ value: 'Id' }, { value: 'Date' }],
          required: true,
          group: 'key',
        },
      ],
      ['', 'API_TOKEN', 'sk-ZQX-SENTINEL', '${env.API_TOKEN}', '1, Date'],
    )
    expect(answers).toEqual({
      '/source/auth/token': '${env.API_TOKEN}',
      '/key/fields': ['Id', 'Date'],
    })
    expect(out).toContain(
      'token — write the name of the environment variable that holds it, as ${env.NAME}; the value itself is never written to the recipe.  [/source/auth/token]',
    )
    expect(out).toContain('${env.NAME}> ')
    expect(out.split('${env.NAME}> ')).toHaveLength(5) // asked four times
    expect(out).toContain('an answer is required')
    expect(out).toContain('write it as ${env.NAME}')
    expect(out).not.toContain('(default:')
    expect(out).not.toContain('ZQX-SENTINEL')
  })
  it('map: column, then operation, then its parameters; "none" gives the bare column', async () => {
    const q: Question = {
      property: '/source/fieldMap/amount',
      message: 'Signed amount',
      kind: 'map',
      options: [{ value: 'Debit' }, { value: 'Credit' }],
      required: true,
      group: 'fieldMap',
    }
    expect((await run([q], ['Credit', ''])).answers).toEqual({
      '/source/fieldMap/amount': 'Credit',
    })
    expect((await run([q], ['1', 'negate'])).answers).toEqual({
      '/source/fieldMap/amount': { negate: 'Debit' },
    })
    expect((await run([q], ['-', 'first', 'Credit, Debit'])).answers).toEqual({
      '/source/fieldMap/amount': { first: ['Credit', 'Debit'] },
    })
    expect((await run([q], ['Credit', 'const', '"EUR"'])).answers).toEqual({
      '/source/fieldMap/amount': { const: 'EUR' },
    })
  })
  it('the engine question is asked in three steps', async () => {
    const q: Question = {
      property: '/source/type',
      message: 'engine',
      kind: 'choice',
      required: true,
      group: 'engine',
      options: [
        { value: 'csv', label: 'CSV', interface: 'file' },
        { value: 'ledger-file', label: 'Ledger files', interface: 'file', domain: 'ledger' },
        { value: 'rest', label: 'REST', interface: 'api' },
      ],
    }
    const { answers, out } = await run([q], ['file', 'ledger', '1'])
    expect(answers).toEqual({ '/source/type': 'ledger-file' })
    expect(out).toContain('What kind of source')
    expect(out).toContain('specific function')
  })
  it('the engine question: Enter at every step follows the default engine', async () => {
    const options = [
      { value: 'csv', label: 'CSV', interface: 'file' },
      { value: 'ledger-file', label: 'Ledger files', interface: 'file', domain: 'ledger' },
      { value: 'rest', label: 'REST', interface: 'api' },
    ]
    const q = (def: string): Question => ({
      property: '/source/type',
      message: 'engine',
      kind: 'choice',
      default: def,
      required: true,
      group: 'engine',
      options,
    })
    expect((await run([q('csv')], ['', '', ''])).answers).toEqual({ '/source/type': 'csv' })
    expect((await run([q('ledger-file')], ['', '', ''])).answers).toEqual({
      '/source/type': 'ledger-file',
    })
    // A domain that excludes the default: Enter at the last step is not an answer.
    const away = await run([q('csv')], ['', 'ledger', '', '1'])
    expect(away.answers).toEqual({ '/source/type': 'ledger-file' })
    expect(away.out).toContain('choose one of the numbers')
  })
  it('raw parses JSON and re-asks on a parse error', async () => {
    const { answers, out } = await run(
      [
        {
          property: '/source/weird',
          message: 'weird',
          kind: 'raw',
          required: true,
          group: 'source',
        },
      ],
      ['{nope', '{"a":1}'],
    )
    expect(answers).toEqual({ '/source/weird': { a: 1 } })
    expect(out).toContain('not valid JSON')
  })
  it('input that ends early rejects instead of hanging', async () => {
    const q: Question = {
      property: '/pipeline',
      message: 'name',
      kind: 'text',
      required: true,
      group: 'identity',
    }
    await expect(run([q], [])).rejects.toThrow(/input ended/)
  })
  it('map lookup re-asks on invalid JSON', async () => {
    const q: Question = {
      property: '/source/fieldMap/amount',
      message: 'Signed amount',
      kind: 'map',
      options: [{ value: 'Debit' }, { value: 'Credit' }],
      required: true,
      group: 'fieldMap',
    }
    const { answers, out } = await run([q], ['Credit', 'lookup', '{nope', '{"D": "debit"}'])
    expect(answers).toEqual({
      '/source/fieldMap/amount': { lookup: 'Credit', table: { D: 'debit' } },
    })
    expect(out).toContain('not valid JSON')
  })
})
