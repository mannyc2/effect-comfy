/**
 * A name a module can change after another imports it, for `data-first` in
 * `../plugin.test.ts`: an import of `counter` reads it live, so a call of
 * `bump` between two reads changes what the second gives.
 */
// oxlint-disable-next-line effect/noModuleLevelMutableState -- a binding that changes is what the test reads
export let counter = 0

export const bump = (): number => (counter += 1)
