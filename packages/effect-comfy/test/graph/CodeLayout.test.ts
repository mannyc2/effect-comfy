/**
 * The code of a workflow is what the repository's formatter makes of the same
 * code on lines that never end. That a formatter leaves the code as it is would
 * say less: it leaves an object that someone broke broken. Each shape that a
 * statement can have is written with a text of every length up to a line's, so
 * that each way to break it is reached, just before and just after it is needed.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Record, String } from "effect"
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
  "a text under a name of five letters": (length) => ({ inputs: { photo: letters(length), seed: 7 } }),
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
  "a class that is not renamed": (length) => ({
    classType: `Made${letters(length)}`,
    inputs: { seed: 7 },
    title: `Made${letters(length)}`
  }),
  "a class in brackets": (length) => ({ classType: `Made|${letters(length)}`, inputs: { seed: 7 }, title: "Mine" }),
  "a class in brackets that is given nothing": (length) => ({
    classType: `Made|${letters(length)}`,
    inputs: {},
    title: `Made|${letters(length)}`
  }),
  "a class in brackets with a long title": (length) => ({
    classType: `Made|${letters(length)}`,
    inputs: { seed: 7 },
    title: letters(36)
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
  "a list in a list": (length) => ({
    inputs: {
      deep: {
        __value__: [
          "a",
          [letters(length)],
          [
            ["b", 1],
            ["c", 2]
          ]
        ]
      }
    }
  }),
  "a list of one object": (length) => ({ inputs: { rows: { __value__: [{ a: letters(length), b: 1 }] } } }),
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
  it.effect.each([120, 80, 50])("on lines of %d columns", (width) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const project = yield* Project.make

      const nodesOf = (shape: (length: number) => Shape) =>
        Array.map(Array.range(1, width), (length): ApiWorkflow.ApiNode => {
          const { classType = `Made${length}`, inputs, title } = shape(length)
          return { class_type: classType, inputs, ...(title !== undefined && { _meta: { title } }) }
        })
      const workflows: Readonly<Record<string, ReadonlyArray<ApiWorkflow.ApiNode>>> = {
        ...Record.map(shapes, (shape) => nodesOf(shape)),
        // The last line lists the nodes that are compiled.
        ...Record.fromEntries(
          Array.map(Array.range(0, 30), (count) => [
            `${count} nodes`,
            Array.makeBy(count, () => ({ class_type: `Save ${letters(count % 4)}`, inputs: {} }))
          ])
        )
      }

      const written = yield* Effect.forEach(Record.toEntries(workflows), ([name, nodes]) =>
        Effect.gen(function* () {
          const workflow = Record.fromEntries(Array.map(nodes, (node, index) => [`${index}`, node]))
          const specs = yield* Effect.forEach(nodes, ({ class_type: classType, inputs }) =>
            // Inputs that cannot be read, so that they take anything.
            classOf(
              classType,
              Record.map(inputs, () => ["INT", { min: "low" }])
            )
          )
          const known = Record.fromEntries(Array.map(specs, (spec) => [spec.classType, spec]))
          return yield* Effect.forEach([known, {}], (classes, index) =>
            Effect.gen(function* () {
              const endless = yield* GraphCodegen.generate(workflow, classes, { width: Infinity })
              const { source, unchecked } = yield* GraphCodegen.generate(workflow, classes, { width })
              assert.lengthOf(unchecked, index === 0 ? 0 : nodes.length)
              return { file: yield* project.write(`code/${name} ${index}.ts`, endless.source), source }
            })
          )
        })
      )
      assert.strictEqual((yield* project.format("code", width)).exitCode, 0)
      yield* Effect.forEach(Array.flatten(written), ({ file, source }) =>
        Effect.map(fs.readFileString(file), (formatted) => assert.strictEqual(source, formatted, file))
      )
    })
  )
})
