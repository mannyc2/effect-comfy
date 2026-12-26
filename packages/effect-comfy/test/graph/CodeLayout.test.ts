/**
 * The code of a workflow is laid out as the repository's formatter would lay
 * it out. Each shape that a statement can have is written with a text of every
 * length up to a line's, so that each way to break it is reached, just before
 * and just after it is needed.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Record, String } from "effect"
import { GraphCodegen } from "../../src/graph/index.ts"
import type { ApiWorkflow } from "../../src/workflow/index.ts"
import { classOf, type Inputs } from "../classes.ts"
import * as Project from "./project.ts"

/** A node with something of a length. */
interface Shape {
  readonly inputs: Inputs
  readonly classType?: string
  readonly title?: string
}

const letters = (length: number) => String.repeat("x", length)

const shapes: Readonly<Record<string, (length: number) => Shape>> = {
  "a text": (length) => ({ inputs: { text: letters(length) } }),
  "a text under a short name": (length) => ({ inputs: { it: letters(length), seed: 7 } }),
  "a text of wide characters": (length) => ({
    inputs: { text: `${letters(length % 7)}${String.repeat("字", length / 2)}` }
  }),
  "a text of emoji and accents": (length) => ({
    inputs: { text: `${letters(length % 7)}${String.repeat("🎨e\u0301", length / 4)}` }
  }),
  "a text with quotes": (length) => ({ inputs: { text: `"it's" ${letters(length)}"` } }),
  "a title": (length) => ({ inputs: {}, title: letters(length) }),
  "a title after inputs": (length) => ({ inputs: { text: letters(length), seed: 7 }, title: "Mine" }),
  "a title after a list that breaks": (length) => ({
    inputs: { sizes: { __value__: [Array.makeBy(length % 5, () => 512), [1, 2]] }, text: letters(length) },
    title: "Mine"
  }),
  "a class": (length) => ({ classType: `Made${letters(length)}`, inputs: { seed: 7 }, title: "Mine" }),
  "a class in brackets": (length) => ({ classType: `Made|${letters(length)}`, inputs: { seed: 7 }, title: "Mine" }),
  "a class in brackets that is given nothing": (length) => ({
    classType: `Made|${letters(length)}`,
    inputs: {},
    title: `Made|${letters(length)}`
  }),
  "a name before a number": (length) => ({ inputs: { [letters(length)]: 7 } }),
  "a name before a negative number": (length) => ({ inputs: { [letters(length)]: -7 } }),
  "a name before a switch": (length) => ({ inputs: { [letters(length)]: true } }),
  "a name before a text": (length) => ({ inputs: { [`a ${letters(length)}`]: "photo" } }),
  "a name before an empty list": (length) => ({ inputs: { [letters(length)]: { __value__: [] } } }),
  "a name before a list": (length) => ({ inputs: { [letters(length)]: { __value__: ["a", "b"] } } }),
  "a list of numbers": (length) => ({
    inputs: { points: { __value__: Array.makeBy(length, (index) => (index % 3 === 0 ? -index : index / 4)) } }
  }),
  "a list of texts": (length) => ({ inputs: { texts: { __value__: [letters(length), "b", true] } } }),
  "a list of lists": (length) => ({ inputs: { pairs: { __value__: [["a", letters(length)], ["b"]] } } }),
  "a list of lists of several items": (length) => ({
    inputs: {
      pairs: {
        __value__: [
          ["a", letters(length)],
          ["b", "c"]
        ]
      }
    }
  }),
  "a list of objects": (length) => ({ inputs: { rows: { __value__: [{ a: letters(length) }, { b: 1 }] } } }),
  "a list of objects of several properties": (length) => ({
    inputs: {
      rows: {
        __value__: [
          { a: letters(length), b: 1 },
          { a: "b", b: 2 }
        ]
      }
    }
  }),
  "an object": (length) => ({ inputs: { settings: { mode: letters(length), "a b": { deep: null, none: {} } } } })
}

layer(NodeServices.layer)("The code of a workflow is as the formatter lays it out", (it) => {
  it.effect.each([120, 80, 60])("on lines of %d columns", (width) =>
    Effect.gen(function* () {
      const project = yield* Project.make
      // As a node that is checked, and as one that is not.
      const write = Effect.fnUntraced(function* (name: string, nodes: ReadonlyArray<ApiWorkflow.ApiNode>) {
        const workflow = Record.fromEntries(Array.map(nodes, (node, index) => [`${index}`, node]))
        const specs = yield* Effect.forEach(nodes, ({ class_type: classType, inputs }) =>
          // Inputs that cannot be read, so that they take anything.
          classOf(
            classType,
            Record.map(inputs, () => ["INT", { min: "low" }])
          )
        )
        const known = Record.fromEntries(Array.map(specs, (spec) => [spec.classType, spec]))
        const checked = yield* GraphCodegen.generate(workflow, known, { width })
        const unchecked = yield* GraphCodegen.generate(workflow, {}, { width })
        assert.strictEqual(checked.unchecked.length, 0)
        yield* project.write(`code/${name}, checked.ts`, checked.source)
        yield* project.write(`code/${name}.ts`, unchecked.source)
      })
      yield* Effect.forEach(Record.toEntries(shapes), ([name, shape]) =>
        write(
          name,
          Array.map(Array.range(1, width), (length) => {
            const { classType = `Made${length}`, inputs, title } = shape(length)
            return { class_type: classType, inputs, ...(title !== undefined && { _meta: { title } }) }
          })
        )
      )
      // The last line, which lists the nodes that are compiled.
      yield* Effect.forEach(Array.range(1, 9), (count) =>
        write(
          `${count} nodes`,
          Array.makeBy(count, () => ({ class_type: `Save Picture ${letters(count)}`, inputs: {} }))
        )
      )
      const formatted = yield* project.format("code", width)
      assert.strictEqual(formatted.exitCode, 0, formatted.output)
    })
  )
})
