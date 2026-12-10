declare module 'jexl' {
  export class Jexl {
    addTransform(name: string, fn: (...args: unknown[]) => unknown): void
    addFunction(name: string, fn: (...args: unknown[]) => unknown): void
    compile(expression: string): { evalSync(context: Record<string, unknown>): unknown }
  }
  const defaultInstance: Jexl & { Jexl: typeof Jexl }
  export default defaultInstance
}
