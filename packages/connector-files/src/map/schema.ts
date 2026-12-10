import type { JsonSchema } from '@portara-io/core'

const ref = { $ref: '#/$defs/fieldMapExpression' }

const scalar = (description: string): JsonSchema => ({
  description,
  oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
})

const op = (
  name: string,
  description: string,
  value: JsonSchema,
  more: Record<string, JsonSchema> = {},
): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  required: [name],
  description,
  properties: {
    [name]: value,
    ...more,
    required: { type: 'boolean', description: 'A null result rejects the row.' },
  },
})

const list = (description: string): JsonSchema => ({
  type: 'array',
  minItems: 1,
  items: ref,
  description,
})

/** Goes under `$defs` at the root of every config schema that uses `fieldMapProperty`. */
export const fieldMapDefs: Record<string, JsonSchema> = {
  fieldMapExpression: {
    description:
      'A column name, or an object with exactly one operation. Inside an operation a bare string is always a column name.',
    oneOf: [
      {
        type: 'string',
        minLength: 1,
        description: 'The value of this column. Text is trimmed; blank text is null.',
      },
      op(
        'from',
        'The value of a column, or of a nested field given as a list of names.',
        {
          description: 'A column name, or a list of names leading into a nested object.',
          oneOf: [
            { type: 'string', minLength: 1 },
            { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
          ],
        },
        {
          optional: {
            type: 'boolean',
            description: 'A column the file does not have gives null instead of rejecting the row.',
          },
        },
      ),
      op('const', 'A fixed value.', scalar('The value: text, a number or a boolean.')),
      op(
        'negate',
        'The value with its sign flipped; with `when`, only when the indicator says so.',
        { ...ref, description: 'A number or a decimal.' },
        {
          when: {
            ...ref,
            description:
              'The indicator. Its value must be listed in `negative` or `positive`, or the row is rejected.',
          },
          negative: {
            type: 'array',
            minItems: 1,
            items: scalar('An indicator value.'),
            description: 'Indicator values that flip the sign.',
          },
          positive: {
            type: 'array',
            minItems: 1,
            items: scalar('An indicator value.'),
            description: 'Indicator values that keep the sign.',
          },
        },
      ),
      op('concat', 'The values joined as text; nulls are skipped.', list('The parts, in order.'), {
        separator: { type: 'string', description: 'Text placed between the parts. Default none.' },
      }),
      op(
        'lookup',
        'The table value for the input. No match and no default rejects the row.',
        { ...ref, description: 'The value to translate.' },
        {
          table: {
            type: 'object',
            minProperties: 1,
            additionalProperties: scalar('The translated value.'),
            description: 'Input value → output value.',
          },
          default: scalar('The result when the input is null or has no entry.'),
        },
      ),
      op(
        'capture',
        'One group of a regular expression match; null when the text does not match.',
        { ...ref, description: 'The text to match.' },
        {
          pattern: {
            type: 'string',
            minLength: 1,
            description: 'A JavaScript regular expression.',
          },
          group: { type: 'integer', minimum: 0, description: 'The group to take. Default 1.' },
        },
      ),
      op('first', 'The first value that is not null.', list('The candidates, in order.')),
    ],
  },
}

/** The `fieldMap` property of a source block. */
export const fieldMapProperty: JsonSchema = {
  type: 'object',
  minProperties: 1,
  additionalProperties: ref,
  description:
    'Output field → how to build it from the typed record. With a fieldMap the record holds only the mapped fields; a dot in a name builds a nested object. Runs before the key is computed, so key.fields name output fields.',
}
