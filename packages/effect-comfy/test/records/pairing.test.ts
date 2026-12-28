/** Which node of another run each node of a run is, in a history whose runs are of a few arrangements. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Record, String } from "effect"
import { isLink } from "../../src/internal/apiGraph.ts"
import { readAll } from "../../src/records/internal/facts.ts"
import { otherOf, pairedWith } from "../../src/records/internal/pairing.ts"
import type { RunRecord } from "../../src/records/index.ts"
import { changed, node, plainWith, run, type Workflow, workflow } from "./pictures.ts"

const [small, large] = ["~aaaaaaaaaaaa", "~bbbbbbbbbbbb"]

/** With another picture, enlarged. It is made of this, by an input of this name. */
const enlarged = (from: readonly [string, number], input = "image", name = large): Workflow => ({
  ...workflow(),
  "21": node("ImageScaleBy", { [input]: [...from], scale_by: 2 }),
  "31": node("SaveImage", { filename_prefix: name, images: ["21", 0] })
})

/** With a small one as well. */
const sizes = (from: readonly [string, number] = ["8", 0], input = "image", names = [small, large]): Workflow => ({
  ...enlarged(from, input, names[1]),
  "20": node("ImageScaleBy", { image: ["8", 0], scale_by: 0.5 }),
  "30": node("SaveImage", { filename_prefix: names[0] ?? "", images: ["20", 0] })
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
  sizes(["8", 0], "image", [large, small]),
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

/** Two workflows each, in which a node that is in both has the same id. */
const twos = (): ReadonlyArray<readonly [Workflow, Workflow]> => {
  const beside = { "49": node("EmptyImage", { width: 64 }), "48": node("SaveImage", { images: ["49", 0] }) }
  const unread = { ...sizes(), "50": node("EmptyImage", { width: 64 }) }
  // A second sampler has a node of its own for the same text.
  const twice = plainWith({
    ...changed("8", { samples: ["13", 0] }),
    "12": node("LatentUpscaleBy", { samples: ["3", 0], scale_by: 1.5 }),
    "13": node("KSampler", { model: ["4", 0], positive: ["2", 0], negative: ["7", 0], latent_image: ["12", 0] }),
    "2": node("CLIPTextEncode", { text: "~3f2a9c01b2c3", clip: ["4", 1] })
  })
  const net = node("ControlNetApplyAdvanced", { positive: ["6", 0], negative: ["7", 0], image: ["34", 0] })
  return [
    [sizes(), { ...sizes(), ...beside }],
    [sizes(["20", 0]), { ...sizes(["20", 0]), ...beside }],
    [unread, { ...unread, ...beside }],
    // The second is made of the first one, or of the same picture.
    [sizes(["20", 0]), sizes()],
    [sizes(), sizes(["20", 0])],
    [twice, plainWith()],
    [plainWith(), twice],
    [
      plainWith(),
      plainWith({
        ...changed("3", { positive: ["33", 0], negative: ["33", 1] }),
        "33": net,
        "34": node("LoadImage", { image: small })
      })
    ]
  ]
}

/** The same workflow with ids of its own, in its order and in the other one. */
const ordered = (nodes: Workflow, name: string): ReadonlyArray<Workflow> => {
  const anew = Record.toEntries(renamed(nodes, (id) => `${name} ${id}`))
  return [Record.fromEntries(anew), Record.fromEntries(Array.reverse(anew))]
}

describe("the nodes of two runs", () => {
  it("are the same ones when all of them have new ids", () => {
    for (const [own, other] of twos()) {
      for (const [mine, their] of Array.cartesian(ordered(own, "old"), ordered(other, "new"))) {
        const [one, two] = [run(1, mine), run(2, their)]
        assert.deepStrictEqual(
          together([one, two])[`${one.id} and ${two.id}`],
          Array.map(Record.keys(mine), (id) => {
            const its = String.replace(id, "old", "new")
            return [id, Record.has(their, its) ? its : undefined]
          })
        )
      }
    }
  })

  it("go together in the same way whatever other runs there are", () => {
    const alone = Array.flatMap(runs, (one, at) =>
      Array.flatMap(Array.drop(runs, at + 1), (two) => Record.toEntries(together([one, two])))
    )
    assert.strictEqual(alone.length, runs.length * (runs.length - 1))
    assert.deepStrictEqual(together(runs), Record.fromEntries(alone))
  })
})
