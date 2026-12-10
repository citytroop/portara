// Test fixture for `portara draft` (apps/cli/test/draft.test.ts): a manifest-only
// profile source with the schema constructs a constrained fieldMap declares — a
// format enum, an account object, a fieldMap with a required output and an
// `anyOf`, and an `if`/`else` on the currency — the same shape as
// packages/config-build/test/fixtures/ledger-file-manifest.ts. The engine is
// never created: the draft cases stop at validation.
export const portaraPlugin = {
  apiVersion: 1,
  name: 'ledger-file',
  version: '1.0.0',
  sources: [
    {
      manifest: {
        manifestVersion: 1,
        id: 'ledger-file',
        kind: 'source',
        interface: 'file',
        domain: 'ledger',
        displayName: 'Ledger files, mapped in YAML',
        version: '0.0.0',
        description:
          'Reads a ledger export in any file format and maps its columns to one entry shape.',
        configSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          required: ['format', 'path', 'account', 'fieldMap'],
          additionalProperties: false,
          $defs: {
            expression: {
              description: 'A column name, or an object with exactly one operation.',
              oneOf: [
                { type: 'string', minLength: 1, description: 'The value of this column.' },
                {
                  type: 'object',
                  additionalProperties: false,
                  required: ['negate'],
                  description: 'The value with its sign flipped.',
                  properties: { negate: { $ref: '#/$defs/expression' } },
                },
              ],
            },
          },
          if: {
            required: ['fieldMap'],
            properties: { fieldMap: { type: 'object', required: ['currency'] } },
          },
          else: { properties: { account: { type: 'object', required: ['currency'] } } },
          properties: {
            format: {
              enum: ['csv', 'xlsx', 'json'],
              description: 'The file format.',
            },
            path: { type: 'string', minLength: 1, description: 'File or glob of exports.' },
            account: {
              type: 'object',
              required: ['id'],
              additionalProperties: false,
              description: 'The account every row belongs to.',
              properties: {
                id: {
                  type: 'string',
                  minLength: 1,
                  description: 'Your identifier for the account.',
                },
                currency: {
                  type: 'string',
                  pattern: '^[A-Z]{3}$',
                  description: 'ISO 4217 currency, used when fieldMap does not map `currency`.',
                },
              },
            },
            options: { type: 'object', description: 'Reading options of the format.' },
            fields: { type: 'object', description: 'How columns are typed.' },
            fieldMap: {
              type: 'object',
              minProperties: 1,
              additionalProperties: { $ref: '#/$defs/expression' },
              description: 'Entry field → how to build it.',
              required: ['amount'],
              anyOf: [
                { required: ['bookingDate'] },
                { required: ['valueDate'] },
                { required: ['transactionDate'] },
              ],
              properties: {
                amount: { $ref: '#/$defs/expression', description: 'Signed amount. Required.' },
                currency: { $ref: '#/$defs/expression', description: 'ISO 4217 code.' },
                bookingDate: { $ref: '#/$defs/expression', description: 'Booking date.' },
                valueDate: { $ref: '#/$defs/expression', description: 'Value date.' },
                transactionDate: { $ref: '#/$defs/expression', description: 'Transaction date.' },
                description: { $ref: '#/$defs/expression', description: 'Free text.' },
              },
            },
          },
        },
        capabilities: { incremental: true, cursorKinds: ['file-watermark'], declaredSchema: true },
        examples: [
          {
            title: 'a CSV ledger export',
            config: {
              format: 'csv',
              path: './data/*.csv',
              account: { id: 'main', currency: 'EUR' },
              fieldMap: { amount: 'Amount', bookingDate: 'Date' },
            },
          },
        ],
      },
      create: () => {
        throw new Error('not used in tests')
      },
    },
  ],
}
