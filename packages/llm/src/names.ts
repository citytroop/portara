import { foldName } from './taxonomy.js'

interface CategoryEntry {
  name: string
  details: Map<string, string>
}
interface GroupEntry {
  name: string
  categories: Map<string, CategoryEntry>
}

/** Running list of names in open mode. Adopts the first spelling seen for each folded key. */
export class NameBook {
  private readonly groups = new Map<string, GroupEntry>()

  adopt(
    group: string,
    category: string,
    detail: string | null,
  ): { categoryGroup: string; category: string; categoryDetail: string | null } {
    const gKey = foldName(group)
    let g = this.groups.get(gKey)
    if (!g) {
      g = { name: group.trim(), categories: new Map() }
      this.groups.set(gKey, g)
    }
    const cKey = foldName(category)
    let c = g.categories.get(cKey)
    if (!c) {
      c = { name: category.trim(), details: new Map() }
      g.categories.set(cKey, c)
    }
    let categoryDetail: string | null = null
    if (detail !== null) {
      const dKey = foldName(detail)
      let d = c.details.get(dKey)
      if (d === undefined) {
        d = detail.trim()
        c.details.set(dKey, d)
      }
      categoryDetail = d
    }
    return { categoryGroup: g.name, category: c.name, categoryDetail }
  }

  /** Names so far, for the prompt: groups in adoption order, each with its categories and details. */
  snapshot(): { name: string; categories: { name: string; details: string[] }[] }[] {
    return [...this.groups.values()].map((g) => ({
      name: g.name,
      categories: [...g.categories.values()].map((c) => ({
        name: c.name,
        details: [...c.details.values()],
      })),
    }))
  }
}
