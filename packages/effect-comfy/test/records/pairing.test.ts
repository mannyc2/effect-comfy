/** Which node of another run each node of a run is, in a history whose runs are of a few arrangements. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Record } from "effect"
import { isLink } from "../../src/internal/apiGraph.ts"
import { readAll } from "../../src/records/internal/facts.ts"
import { otherOf, pairedWith } from "../../src/records/internal/pairing.ts"
import type { RunRecord } from "../../src/records/index.ts"
import { node, run, type Workflow, workflow } from "./pictures.ts"

/** With another picture, enlarged. It is made of this, by an input of this name. */
const enlarged = (from: readonly [string, number], input = "image"): Workflow => ({
  ...workflow(),
  "21": node("ImageScaleBy", { [input]: [...from], scale_by: 2 }),
  "31": node("SaveImage", { filename_prefix: "large", images: ["21", 0] })
})

/** With a small one as well. */
const sizes = (from: readonly [string, number] = ["8", 0], input = "image"): Workflow => ({
  ...enlarged(from, input),
  "20": node("ImageScaleBy", { image: ["8", 0], scale_by: 0.5 }),
  "30": node("SaveImage", { filename_prefix: "small", images: ["20", 0] })
})

/** The same workflow with other ids. */
const renamed = (nodes: Workflow, nameOf: (id: string) => string): Workflow =>
  Record.fromEntries(
    Array.map(Record.toEntries(nodes), ([id, { class_type: classType, inputs }]) => [
      nameOf(id),
      node(
        classType,
        Record.map(inputs, (value) => (isLink(value) ? [nameOf(value[0]), value[1]] : value))
      )
    ])
  )

const exchanged: Record.ReadonlyRecord<string, string> = { "20": "21", "21": "20", "30": "31", "31": "30" }

const each = [
  sizes(),
  sizes(["20", 0]),
  sizes(["8", 1]),
  sizes(["8", 0], "picture"),
  sizes(["4", 0]),
  // The loader is the second node. There is none with the id "1".
  enlarged(["4", 0]),
  enlarged(["1", 0])
]
const runs = Array.map(
  Array.flatMap(each, (nodes) => [
    nodes,
    renamed(nodes, (id) => `new ${id}`),
    // The same ids once more, for other nodes.
    renamed(nodes, (id) => `new ${exchanged[id] ?? id}`),
    renamed(nodes, (id) => `newer ${id}`)
  ]),
  (nodes, second) => run(second, nodes)
)

const together = (history: ReadonlyArray<RunRecord.RunRecord>): Record.ReadonlyRecord<string, unknown> => {
  const all = readAll(history, () => false)
  return Record.fromEntries(
    Array.flatMap(Array.fromIterable(all.byId.values()), (own) =>
      Array.map(
        pairedWith(all, own, () => true),
        ({ facts, pairs }) => [
          `${own.run.id} and ${facts.run.id}`,
          Array.map(own.nodes, ({ id }) => [id, otherOf(pairs, id)?.id])
        ]
      )
    )
  )
}

describe("the nodes of two runs", () => {
  it("go together in the same way whatever other runs there are", () => {
    const alone = Array.flatMap(runs, (one, at) =>
      Array.flatMap(Array.drop(runs, at + 1), (two) => Record.toEntries(together([one, two])))
    )
    assert.strictEqual(alone.length, runs.length * (runs.length - 1))
    assert.deepStrictEqual(together(runs), Record.fromEntries(alone))
  })
})
