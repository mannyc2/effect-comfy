/** Which entries of a package's `exports` `check:dist` imports as an npm user would. */
import { assert, describe, it } from "@effect/vitest"
import { entryPoints } from "./entry-points.ts"

const source = { "@effect-comfy/source": "./src/index.ts" }

describe("entryPoints", () => {
  it("gives what npm users can import", () => {
    const exports = {
      ".": { ...source, types: "./dist/index.d.ts", default: "./dist/index.js" },
      "./plain": "./dist/plain.js",
      "./files/*": "./dist/*.js",
      "./package.json": "./package.json"
    }
    assert.deepStrictEqual(entryPoints({ name: "effect-comfy", exports }), ["effect-comfy", "effect-comfy/plain"])
    assert.deepStrictEqual(entryPoints({ name: "effect-comfy" }), [])
  })

  it("leaves out only an entry that has nothing but the source", () => {
    const exports = {
      "./eval": source,
      // Each lost its `default`: importing it fails, which is for the check to find.
      "./testing": { ...source, import: "./dist/testing/gone.js" },
      "./graph": { ...source, types: "./dist/graph/index.d.ts" }
    }
    assert.deepStrictEqual(entryPoints({ name: "effect-comfy", exports }), [
      "effect-comfy/testing",
      "effect-comfy/graph"
    ])
  })
})
