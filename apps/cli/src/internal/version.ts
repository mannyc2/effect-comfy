/**
 * The version `comfy --version` prints: the one in this package's
 * `package.json`, which `test/version.test.ts` checks it against, so a bump
 * that leaves this behind fails the gate.
 */
export const version = "0.0.11"
