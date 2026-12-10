import { DECIMAL_LOCALES, type DecimalOptions } from '@portara-io/core'

import type { FieldSpec } from '../config.js'
export {
  decimalFromNumber,
  type DecimalOptions,
  negateDecimal,
  parseDecimalText,
  parseImpliedDecimal,
} from '@portara-io/core'

export function separatorsFor(spec: Extract<FieldSpec, { type: 'decimal' }>): DecimalOptions {
  const loc = spec.locale === undefined ? undefined : DECIMAL_LOCALES[spec.locale]
  const out: DecimalOptions = {
    decimalSeparator: spec.decimalSeparator ?? loc?.decimalSeparator ?? '.',
  }
  const group = spec.groupSeparator ?? loc?.groupSeparator
  if (group !== undefined) out.groupSeparator = group
  if (spec.scale !== undefined) out.scale = spec.scale
  return out
}
