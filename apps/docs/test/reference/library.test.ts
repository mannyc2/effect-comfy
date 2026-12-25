import { assert, describe, it } from "@effect/vitest"
import { Array, Order, Predicate, Record, Schema } from "effect"
import * as Client from "effect-comfy"
import * as Cli from "effect-comfy/cli"
import * as Draw from "effect-comfy/draw"
import * as Graph from "effect-comfy/graph"
import * as Host from "effect-comfy/host"
import * as Mcp from "effect-comfy/mcp"
import * as Pool from "effect-comfy/pool"
import * as Testing from "effect-comfy/testing"
import * as Workflow from "effect-comfy/workflow"
import { mishaps } from "../../scripts/reference/mishaps.ts"

const exportsIn = (module: object) => Record.toEntries<string, unknown>({ ...module })

/** Everything that a module of the library exports, by its name there. */
const exported = Array.flatMap([Client, Cli, Draw, Graph, Host, Mcp, Pool, Testing, Workflow], (entryPoint) =>
  Array.flatMap(exportsIn(entryPoint), ([module, value]) =>
    Predicate.isObject(value)
      ? Array.map(exportsIn(value), ([name, each]) => ({ called: `${module}.${name}`, each }))
      : []
  )
)

const isError = (value: unknown) =>
  Predicate.isFunction(value) && Schema.isSchema(value) && value.prototype instanceof Error

describe("the page of errors", () => {
  it("has every error of the library once", () => {
    const placed = Array.flatMap(mishaps, ({ errors }) => errors)
    const errors = Array.flatMap(exported, ({ called, each }) => (isError(each) ? [called] : []))
    assert.isAbove(errors.length, 40)
    assert.deepStrictEqual(Array.sort(placed, Order.String), Array.sort(Array.dedupe(errors), Order.String))
  })
})
