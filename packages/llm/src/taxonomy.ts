import { parse } from 'yaml'

export interface TaxonomyCategory {
  name: string
  details: string[]
}
export interface TaxonomyGroup {
  name: string
  categories: TaxonomyCategory[]
}
export interface Taxonomy {
  groups: TaxonomyGroup[]
}

export class TaxonomyError extends Error {
  override name = 'TaxonomyError'
}

/** Case- and whitespace-insensitive key used for every name comparison. */
export function foldName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

function isPlainMap(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** A list item that is a text name, or a single-key map `name: value`. */
function entry(item: unknown, where: string): { name: string; value: unknown } {
  if (typeof item === 'string') return { name: item.trim(), value: null }
  if (isPlainMap(item)) {
    const keys = Object.keys(item)
    if (keys.length !== 1) {
      throw new TaxonomyError(`taxonomy entry under ${where} must have exactly one name`)
    }
    const key = keys[0] as string
    return { name: key.trim(), value: item[key] }
  }
  throw new TaxonomyError(`taxonomy entry under ${where} must be a name or a single-key map`)
}

function children(value: unknown, name: string): unknown[] {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) return value
  throw new TaxonomyError(`taxonomy "${name}" must hold a list`)
}

/**
 * Parses the taxonomy YAML: a list of single-key maps (group), whose
 * value lists categories; a category is a string or a single-key map holding a
 * list of detail strings. Throws TaxonomyError.
 */
export function parseTaxonomy(yamlText: string): Taxonomy {
  let doc: unknown
  try {
    doc = parse(yamlText)
  } catch (e) {
    throw new TaxonomyError(`taxonomy is not valid YAML: ${(e as Error).message}`)
  }
  if (!Array.isArray(doc)) throw new TaxonomyError('taxonomy must be a list of groups')
  if (doc.length === 0) throw new TaxonomyError('taxonomy needs at least one group')

  const seen = new Set<string>()
  const claim = (name: string): string => {
    if (name === '') throw new TaxonomyError('taxonomy names must not be empty')
    const folded = foldName(name)
    if (seen.has(folded)) throw new TaxonomyError(`taxonomy name "${folded}" is used twice`)
    seen.add(folded)
    return name
  }

  const groups: TaxonomyGroup[] = []
  for (const g of doc) {
    const group = entry(g, 'the top level')
    const groupName = claim(group.name)
    const categories: TaxonomyCategory[] = []
    for (const c of children(group.value, groupName)) {
      const cat = entry(c, `"${groupName}"`)
      const catName = claim(cat.name)
      const details: string[] = []
      for (const d of children(cat.value, catName)) {
        if (typeof d !== 'string') {
          const deep = isPlainMap(d) ? (Object.keys(d)[0] ?? catName) : catName
          throw new TaxonomyError(`taxonomy has more than three levels at "${deep}"`)
        }
        details.push(claim(d.trim()))
      }
      categories.push({ name: catName, details })
    }
    groups.push({ name: groupName, categories })
  }
  return { groups }
}

/** Canonical rendering: one line per level, in file order. Part of the cache key and the prompt. */
export function taxonomyText(t: Taxonomy): string {
  const lines: string[] = []
  for (const g of t.groups) {
    lines.push(g.name)
    for (const c of g.categories) {
      lines.push(`${g.name} > ${c.name}`)
      for (const d of c.details) lines.push(`${g.name} > ${c.name} > ${d}`)
    }
  }
  return lines.join('\n')
}

/**
 * Resolves a (group, category, detail|null) answer against the taxonomy by
 * folded name; returns the taxonomy's own spelling, or an error naming what is wrong.
 */
export function resolvePath(
  t: Taxonomy,
  group: string,
  category: string,
  detail: string | null,
):
  | { ok: true; categoryGroup: string; category: string; categoryDetail: string | null }
  | { ok: false; error: string } {
  const g = t.groups.find((x) => foldName(x.name) === foldName(group))
  if (!g) return { ok: false, error: `group "${group}" is not in the taxonomy` }
  const c = g.categories.find((x) => foldName(x.name) === foldName(category))
  if (!c) return { ok: false, error: `category "${category}" is not under group "${g.name}"` }
  if (detail === null) {
    return { ok: true, categoryGroup: g.name, category: c.name, categoryDetail: null }
  }
  const d = c.details.find((x) => foldName(x) === foldName(detail))
  if (d === undefined)
    return { ok: false, error: `detail "${detail}" is not under category "${c.name}"` }
  return { ok: true, categoryGroup: g.name, category: c.name, categoryDetail: d }
}
