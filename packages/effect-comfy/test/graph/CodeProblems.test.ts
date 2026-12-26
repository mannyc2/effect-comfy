/** The workflows that cannot be written as code, and what the failure says of each. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, String } from "effect"
import { GraphCodegen } from "../../src/graph/index.ts"
import { classOf } from "../classes.ts"

const { Loop, MalformedLink, MissingOutput, MissingSource } = GraphCodegen.Problem.cases

const load = { class_type: "Load", inputs: {} }
const showing = (link: unknown) => ({ class_type: "Show", inputs: { it: link } })

const listMessage =
  'Node 2\'s it holds a list that is not a link, and ComfyUI reads it as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0]. A list value is sent as { "__value__": [...] }, but for one text and one number, which ComfyUI reads as a link even there: write that number as text.'
const malformed = MalformedLink.make({ nodeId: "2", input: "it" })

describe("A workflow is refused, with all that is wrong with it, for", () => {
  it.effect.each<
    readonly [
      what: string,
      workflow: Readonly<Record<string, ReturnType<typeof showing> | typeof load>>,
      problems: ReadonlyArray<readonly [problem: GraphCodegen.Problem, message: string]>
    ]
  >([
    [
      "a link to a node that it lacks",
      { "2": showing(["7", 0]) },
      [
        [
          MissingSource.make({ nodeId: "2", input: "it", source: "7" }),
          "Node 2's it links to node 7, which the workflow does not have. Link it to a node it has."
        ]
      ]
    ],
    [
      "a link to an output that the class lacks",
      { "1": load, "2": showing(["1", 1]), "3": showing(["2", 2]) },
      [
        [
          MissingOutput.make({ nodeId: "2", input: "it", source: "1", sourceClass: "Load", slot: 1, outputs: 1 }),
          "Node 2's it links to output 1 of node 1, but Load has 1 output, numbered from 0."
        ],
        [
          MissingOutput.make({ nodeId: "3", input: "it", source: "2", sourceClass: "Show", slot: 2, outputs: 0 }),
          "Node 3's it links to output 2 of node 2, but Show has 0 outputs, numbered from 0."
        ]
      ]
    ],
    ["a list of one item", { "1": load, "2": showing(["1"]) }, [[malformed, listMessage]]],
    ["a list of three items", { "1": load, "2": showing(["1", 0, 0]) }, [[malformed, listMessage]]],
    ["a link to an output by its name", { "1": load, "2": showing(["1", "IMAGE"]) }, [[malformed, listMessage]]],
    ["a link to an output before the first", { "1": load, "2": showing(["1", -1]) }, [[malformed, listMessage]]],
    [
      "a list value that ComfyUI takes for a link",
      { "2": showing({ __value__: ["cat", 2] }) },
      [[malformed, listMessage]]
    ],
    ["one that names a node", { "1": load, "2": showing({ __value__: ["1", 0] }) }, [[malformed, listMessage]]],
    [
      "one of each at once",
      { "1": showing(["1", 0, 0]), "2": showing(["3", 0]), "3": showing(["2", 0]), "4": showing(["7", 0]) },
      [
        [MalformedLink.make({ nodeId: "1", input: "it" }), String.replace(listMessage, "Node 2", "Node 1")],
        [
          MissingSource.make({ nodeId: "4", input: "it", source: "7" }),
          "Node 4's it links to node 7, which the workflow does not have. Link it to a node it has."
        ],
        [
          MissingOutput.make({ nodeId: "2", input: "it", source: "3", sourceClass: "Show", slot: 0, outputs: 0 }),
          "Node 2's it links to output 0 of node 3, but Show has 0 outputs, numbered from 0."
        ],
        [
          MissingOutput.make({ nodeId: "3", input: "it", source: "2", sourceClass: "Show", slot: 0, outputs: 0 }),
          "Node 3's it links to output 0 of node 2, but Show has 0 outputs, numbered from 0."
        ],
        [
          Loop.make({ nodes: ["2", "3"] }),
          "Nodes 2, 3 read from each other in a loop, which ComfyUI cannot run. Break the loop."
        ]
      ]
    ]
  ])("%s", ([, workflow, problems]) =>
    Effect.gen(function* () {
      const specs = {
        Load: yield* classOf("Load", {}, { output: ["IMAGE"] }),
        Show: yield* classOf("Show", { it: ["IMAGE", {}] })
      }
      const failure = yield* Effect.flip(GraphCodegen.generate(workflow, specs))
      assert.instanceOf(failure, GraphCodegen.InvalidWorkflow)
      assert.deepStrictEqual<ReadonlyArray<GraphCodegen.Problem>>(
        failure.problems,
        Array.map(problems, ([problem]) => problem)
      )
      assert.strictEqual(
        failure.message,
        Array.join(
          Array.map(problems, ([, message]) => message),
          "\n"
        )
      )
    })
  )

  it.effect("nodes that read each other in a loop, each loop once and without those that only read it", () =>
    Effect.gen(function* () {
      const reads = { "1": "2", "2": "1", "3": "1", "4": "4", "5": "6", "6": "7", "7": "5" }
      const failure = yield* Effect.flip(
        GraphCodegen.generate(
          Record.map(reads, (source) => showing([source, 0])),
          {}
        )
      )
      assert.deepStrictEqual(failure.problems, [
        Loop.make({ nodes: ["1", "2"] }),
        Loop.make({ nodes: ["4"] }),
        Loop.make({ nodes: ["5", "6", "7"] })
      ])
      assert.strictEqual(
        failure.message,
        `Nodes 1, 2 read from each other in a loop, which ComfyUI cannot run. Break the loop.
Node 4 reads from itself, which ComfyUI cannot run. Break the loop.
Nodes 5, 6, 7 read from each other in a loop, which ComfyUI cannot run. Break the loop.`
      )
    })
  )
})
