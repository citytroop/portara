import type { JsonSchema, TransformStepDescriptor } from '@portara-io/core'

const scalar: JsonSchema = {
  anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
}
const scalarOrNull: JsonSchema = {
  anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }],
}

const mapField: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    from: {
      type: 'string',
      minLength: 1,
      description: 'Source field to read; defaults to the target field name.',
    },
    cast: {
      enum: ['string', 'integer', 'number', 'decimal', 'boolean', 'date', 'datetime'],
      description: 'Type to convert the value to. Unparseable values fail the row.',
    },
    default: {
      ...scalarOrNull,
      description:
        'Value used when the source field is missing or null. An empty string is kept as it is.',
    },
    expression: {
      type: 'string',
      minLength: 1,
      description: 'Expression computing the value. Exclusive with `from` and `cast`.',
    },
    pattern: {
      type: 'string',
      minLength: 1,
      description: 'Date/datetime format pattern used when `cast` is date or datetime.',
    },
    timezone: {
      type: 'string',
      minLength: 1,
      description: 'IANA time zone applied to datetime values without an offset.',
    },
    locale: {
      type: 'string',
      minLength: 1,
      description: 'Locale (e.g. el, de) deciding decimal and group separators for numeric casts.',
    },
    decimalSeparator: {
      type: 'string',
      minLength: 1,
      maxLength: 1,
      description: 'Decimal separator character, overriding the locale.',
    },
    groupSeparator: {
      type: 'string',
      maxLength: 1,
      description: 'Thousands separator character, overriding the locale.',
    },
    scale: {
      type: 'integer',
      minimum: 0,
      description: 'Number of fraction digits for `decimal` output.',
    },
    impliedDecimals: {
      type: 'integer',
      minimum: 0,
      description: 'Digits of the integer text that are implicitly after the decimal point.',
    },
  },
}

export const transformCatalog: TransformStepDescriptor[] = [
  {
    kind: 'map',
    description:
      'Renames, casts and defaults fields. Each key is a target field; the value says how to build it.',
    paramsSchema: {
      type: 'object',
      minProperties: 1,
      description: 'Map of target field name to its build rule.',
      additionalProperties: mapField,
    },
    example: { map: { amount: { from: 'Amount', cast: 'decimal', locale: 'el', scale: 2 } } },
  },
  {
    kind: 'filter',
    description: 'Keeps a row when the expression is truthy; other rows are dropped (not failed).',
    paramsSchema: {
      type: 'string',
      minLength: 1,
      description: 'Boolean expression over the row payload.',
    },
    example: { filter: "amount != '0.00'" },
  },
  {
    kind: 'derive',
    description: 'Adds computed fields. Each key is a new field; the value is an expression.',
    paramsSchema: {
      type: 'object',
      minProperties: 1,
      description: 'Map of new field name to its expression.',
      additionalProperties: {
        type: 'string',
        minLength: 1,
        description: 'Expression over the row payload.',
      },
    },
    example: { derive: { isDebit: 'number(amount) < 0' } },
  },
  {
    kind: 'lookup',
    description: 'Maps a field value through an inline table or a CSV file.',
    paramsSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['field'],
      properties: {
        field: {
          type: 'string',
          minLength: 1,
          description: 'Payload field whose value is looked up.',
        },
        into: {
          type: 'string',
          minLength: 1,
          description: 'Field receiving the result; defaults to overwriting `field`.',
        },
        table: {
          type: 'object',
          description: 'Inline key to value table. Exactly one of `table` and `file`.',
          additionalProperties: scalar,
        },
        file: {
          type: 'string',
          minLength: 1,
          description:
            'CSV file (relative to the pipeline YAML). Exactly one of `table` and `file`.',
        },
        columns: {
          type: 'object',
          additionalProperties: false,
          required: ['key', 'value'],
          description: 'Which CSV columns hold the key and the value.',
          properties: {
            key: { type: 'string', minLength: 1, description: 'Column holding the lookup key.' },
            value: { type: 'string', minLength: 1, description: 'Column holding the result.' },
          },
        },
        onMiss: {
          enum: ['keep', 'null', 'fail'],
          description: 'When the key is absent: keep the value, set null, or fail the row.',
        },
        default: {
          ...scalar,
          description: 'Value used on a miss; takes precedence over `onMiss`.',
        },
      },
    },
    example: { lookup: { field: 'merchant', into: 'category', table: { TESCO: 'groceries' } } },
  },
  {
    kind: 'rules',
    description: 'Sets fields on rows matching a condition; first match wins per rule order.',
    paramsSchema: {
      description: 'A rules file path, or an inline list of rules.',
      anyOf: [
        { type: 'string', minLength: 1, description: 'Path to a YAML rules file.' },
        {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['when', 'set'],
            properties: {
              when: { type: 'string', minLength: 1, description: 'Condition expression.' },
              set: {
                type: 'object',
                minProperties: 1,
                description: 'Fields to set when the condition holds.',
                additionalProperties: scalar,
              },
            },
          },
        },
      ],
    },
    example: {
      rules: [{ when: "merchant|lower|contains('tesco')", set: { category: 'groceries' } }],
    },
  },
  {
    kind: 'script',
    description: 'Runs a custom JavaScript module over each batch (Tier-2 escape hatch).',
    paramsSchema: {
      type: 'string',
      minLength: 1,
      description: 'Module path, relative to the pipeline YAML.',
    },
    example: { script: './steps/dedupe.mjs' },
  },
  {
    kind: 'llm-classify',
    description:
      'Classifies rows with a language model against your instructions and an optional taxonomy. Only the fields listed in `send` leave the machine.',
    paramsSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['instructions', 'send'],
      properties: {
        when: {
          type: 'string',
          minLength: 1,
          description:
            'Expression selecting the rows to send. Default: rows whose `category` is null or absent.',
        },
        instructions: {
          type: 'string',
          minLength: 1,
          description: 'Markdown file with your instructions, relative to the pipeline YAML.',
        },
        taxonomy: {
          type: 'string',
          minLength: 1,
          description:
            'Optional YAML taxonomy, up to three levels. Omit it and the model proposes names, written to categories.discovered.yml.',
        },
        send: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', minLength: 1 },
          description:
            'Fields the model may see, dotted paths allowed. IBAN, account, card and raw fields are refused.',
        },
        model: {
          type: 'string',
          default: 'claude-opus-5-5',
          description: 'Model id used for classification.',
        },
        promptVersion: {
          type: 'integer',
          minimum: 1,
          default: 1,
          description: 'Bump to invalidate cached answers after changing the prompt design.',
        },
        flags: {
          type: 'object',
          propertyNames: { pattern: '^[a-z0-9][a-z0-9-]*$' },
          additionalProperties: { type: 'string', minLength: 1 },
          description:
            'Review flags the model may attach to an answer, as name: meaning (one line each). The meaning is shown to the model. `needs-review` is always available; with no flags declared it is the only one.',
        },
        batchSize: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 50,
          description:
            'Rows per model request. At most 100: the model thinks before it answers and both count against the reply budget, so a larger batch is cut off and paid for again on every rerun.',
        },
        minConfidence: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          default: 0.7,
          description: 'Answers below this confidence are handled per `onLowConfidence`.',
        },
        onLowConfidence: {
          enum: ['unclassified', 'flag'],
          default: 'unclassified',
          description:
            "`unclassified`: discard the weak answer and mark the row for manual review, the note keeps the model's proposal. `flag`: keep the answer and add the `needs-review` flag.",
        },
        cache: {
          type: 'boolean',
          default: true,
          description: 'Reuse earlier answers for identical inputs.',
        },
        apiKey: {
          type: 'string',
          description: 'Only ever ${env.NAME}. Omitted: the SDK reads ANTHROPIC_API_KEY.',
          'x-portara': { ask: 'secret' },
        },
      },
    },
    example: {
      'llm-classify': {
        instructions: './classify.md',
        taxonomy: './categories.yml',
        send: ['description', 'counterparty.name', 'amount', 'currency'],
      },
    },
  },
]
