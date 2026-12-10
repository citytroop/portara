/** Assign an own enumerable data property; unlike `obj[k] = v` this never triggers the `__proto__` setter. */
export function setOwn(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}
