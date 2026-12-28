/** The workflows that cannot be written as code. */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Record } from "effect"
import { GraphCodegen } from "../../src/graph/index.ts"
import { EditorWorkflow, WorkflowProblem } from "../../src/workflow/index.ts"
import { classOf } from "../classes.ts"

const { Loop, MalformedLink, MissingOutput, MissingSource } = WorkflowProblem.WorkflowProblem.cases

const load = { class_type: "Load", inputs: {} }
const showing = (link: unknown) => ({ class_type: "Show", inputs: { it: link } })

const at = (nodeId: string) => ({ nodeId, classType: "Show", input: "it" })
const malformed = MalformedLink.make(at("2"))

describe("A workflow is refused, with all that is wrong with it, for", () => {
  it.effect.each<
    readonly [
      what: string,
      workflow: Readonly<Record<string, ReturnType<typeof showing> | typeof load>>,
      problems: ReadonlyArray<WorkflowProblem.WorkflowProblem>
    ]
  >([
    ["a link to a node that it lacks", { "2": showing(["7", 0]) }, [MissingSource.make({ ...at("2"), source: "7" })]],
    [
      "a link to an output that the class lacks",
      { "1": load, "2": showing(["1", 1]), "3": showing(["2", 2]) },
      [
        MissingOutput.make({ ...at("2"), source: "1", sourceClass: "Load", slot: 1, outputs: 1 }),
        MissingOutput.make({ ...at("3"), source: "2", sourceClass: "Show", slot: 2, outputs: 0 })
      ]
    ],
    ["a list of one item", { "1": load, "2": showing(["1"]) }, [malformed]],
    ["a list of three items", { "1": load, "2": showing(["1", 0, 0]) }, [malformed]],
    ["a link to an output by its name", { "1": load, "2": showing(["1", "IMAGE"]) }, [malformed]],
    ["a link to an output before the first", { "1": load, "2": showing(["1", -1]) }, [malformed]],
    ["a list value that ComfyUI takes for a link", { "2": showing({ __value__: ["cat", 2] }) }, [malformed]],
    ["one that names a node", { "1": load, "2": showing({ __value__: ["1", 0] }) }, [malformed]],
    // Neither `Object.prototype`'s names, nor the outputs of a class it does not know.
    [
      "a link to a node called as what every object has",
      { "1": { class_type: "toString", inputs: {} }, "2": showing(["constructor", 9]), "3": showing(["1", 9]) },
      [MissingSource.make({ ...at("2"), source: "constructor" })]
    ],
    [
      "one of each at once",
      { "1": showing(["1", 0, 0]), "2": showing(["3", 0]), "3": showing(["2", 0]), "4": showing(["7", 0]) },
      [
        MalformedLink.make(at("1")),
        MissingOutput.make({ ...at("2"), source: "3", sourceClass: "Show", slot: 0, outputs: 0 }),
        MissingOutput.make({ ...at("3"), source: "2", sourceClass: "Show", slot: 0, outputs: 0 }),
        MissingSource.make({ ...at("4"), source: "7" }),
        Loop.make({ nodes: ["2", "3"] })
      ]
    ]
  ])("%s", ([, workflow, problems]) =>
    Effect.gen(function* () {
      const specs = {
        Load: yield* classOf("Load", {}, { output: ["IMAGE"] }),
        Show: yield* classOf("Show", { it: ["IMAGE", {}] })
      }
      const failure = yield* Effect.flip(GraphCodegen.generate(workflow, specs))
      assert.instanceOf(failure, EditorWorkflow.ConversionFailed)
      assert.deepStrictEqual(failure.problems, problems)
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
        `Nodes 1, 2 feed each other in a loop, which ComfyUI cannot run. Remove one of the links.
Node 4 feeds itself in a loop, which ComfyUI cannot run. Remove one of the links.
Nodes 5, 6, 7 feed each other in a loop, which ComfyUI cannot run. Remove one of the links.`
      )
    })
  )
})
