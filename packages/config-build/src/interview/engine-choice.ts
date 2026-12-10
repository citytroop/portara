import type { ConnectorManifest } from '@portara-io/core'

import type { Answers, Question, QuestionOption } from './question.js'

/** The opening question: which engine. Options carry interface and domain so a terminal can ask in three steps (specs/draft-protocol.md, "The engine question"). */
export function engineQuestion(
  manifests: ConnectorManifest[],
  opts: { interface?: string } = {},
): Question {
  const options: QuestionOption[] = manifests
    .filter(
      (m) =>
        m.kind === 'source' && (opts.interface === undefined || m.interface === opts.interface),
    )
    .map((m) => ({
      value: m.id,
      label: m.displayName,
      ...(m.description === undefined ? {} : { description: m.description }),
      ...(m.interface === undefined ? {} : { interface: m.interface }),
      ...(m.domain === undefined ? {} : { domain: m.domain }),
    }))
  return {
    property: '/source/type',
    message: 'Which engine reads this source?',
    kind: 'choice',
    options,
    required: true,
    group: 'engine',
  }
}

export function pickManifest(
  manifests: ConnectorManifest[],
  answers: Answers,
): ConnectorManifest | undefined {
  const type = answers['/source/type']
  return typeof type === 'string' ? manifests.find((m) => m.id === type) : undefined
}

export const interfacesOf = (manifests: ConnectorManifest[]): string[] => [
  ...new Set(
    manifests.map((m) => m.interface).filter((i): i is NonNullable<typeof i> => i !== undefined),
  ),
]

export const domainsOf = (manifests: ConnectorManifest[], iface?: string): string[] => [
  ...new Set(
    manifests
      .filter((m) => iface === undefined || m.interface === iface)
      .map((m) => m.domain)
      .filter((d): d is string => d !== undefined),
  ),
]
