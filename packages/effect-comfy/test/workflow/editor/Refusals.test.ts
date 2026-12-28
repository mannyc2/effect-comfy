/** What cannot be converted, and what is said of it: every problem at once, each by its node. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect } from "effect"
import { WorkflowProblem } from "../../../src/workflow/index.ts"
import { bypassed, type Node, problemsOf, sent, socket, subgraph, workflowOf } from "./graphs.ts"

const Problem = WorkflowProblem.WorkflowProblem

describe("A legacy group node", () => {
  const definition = { extra: { groupNodes: { Old: { nodes: [{ type: "LoadImage" }], links: [], external: [] } } } }
  const load: Node = { type: "LoadImage", values: ["cat.png", "image"] }

  it.effect.each<readonly [node: string, group: Node]>([
    ["as editors before 1.16 name its type", { type: "workflow/Old" }],
    ["as later ones do", { type: "workflow>Old" }],
    ["when it is bypassed, as the editor turns that one into a subgraph too", { type: "workflow>Old", mode: bypassed }]
  ])("is refused, %s", ([, group]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* problemsOf({ ...workflowOf({ 1: load, 2: group }), ...definition }), [
        Problem.cases.GroupNodes.make({})
      ])
      const inside = workflowOf({ 1: load, 2: { type: "sub" } }, [subgraph("sub", {}, {}, { 3: group })])
      assert.deepStrictEqual(yield* problemsOf({ ...inside, ...definition }), [Problem.cases.GroupNodes.make({})])
    })
  )

  // The editor keeps the definition when the last node made of it is gone, so
  // to open the file and save it again would not help.
  it.effect("is not there when the file only has a definition of one", () =>
    Effect.gen(function* () {
      const api = yield* sent({ ...workflowOf({ 1: load }), ...definition })
      assert.deepStrictEqual(api, { "1": { image: "cat.png" } })
    })
  )
})

describe("A workflow is refused", () => {
  it.effect("when the file is not one", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf({ nodes: [{ id: 1 }] })
      assert.deepStrictEqual(
        Array.map(problems, (problem) => Problem.guards.Malformed(problem)),
        [true]
      )
    })
  )

  it.effect("when a subgraph contains itself, which the editor cannot queue", () =>
    Effect.gen(function* () {
      const loop = subgraph("loop", {}, {}, { 3: { type: "loop" } })
      assert.deepStrictEqual(yield* problemsOf(workflowOf({ 2: { type: "loop" } }, [loop])), [
        Problem.cases.Malformed.make({
          message:
            "Subgraph loop contains itself (node 2:3). Take it out of itself in ComfyUI, and save the workflow again."
        })
      ])
    })
  )

  // Looking these up on a plain object finds what every object has.
  it.effect.each(["toString", "constructor", "__proto__"])("when the server lacks a class called %s", (classType) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* problemsOf(workflowOf({ 1: { type: classType } })), [
        Problem.cases.UnknownNodeClass.make({ nodeId: "1", classType })
      ])
    })
  )

  it.effect("with every problem it has, and what to do about each", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf(
        workflowOf({
          1: { type: "UpscaleModelLoader", values: ["4x.pth"] },
          2: { type: "ExampleDynamic", values: [512, "lanczos"] },
          3: { type: "CLIPTextEncode", values: ["a {cat|dog} in a hat"] },
          4: { type: "SaveImage", values: ["%date:yyyy-MM-dd%/img"] },
          5: { type: "GetNode", outputs: ["IMAGE"], values: ["missing"] },
          6: { type: "SaveImage", inputs: { images: socket("IMAGE", [5, 0]) }, values: ["x"] }
        })
      )
      assert.deepStrictEqual(
        Array.map(problems, (problem) => WorkflowProblem.describe(problem)),
        [
          "Node 1 is a UpscaleModelLoader, which the server does not have. Install the custom node that provides it, or remove node 1. If it is installed, ComfyUI's log says why it does not work, or the classes that comfy codegen wrote are older than it.",
          "Node 2 (ExampleDynamic) saved 2 widget values where its class has 0. Open it in ComfyUI and save it again.",
          "Node 3 (CLIPTextEncode)'s text: the editor picks one option of each {a|b} at random here when it queues; write the text it should send.",
          "Node 4 (SaveImage)'s filename_prefix: the editor fills in %date:…% patterns here when it queues; write the prefix it should send.",
          'Node 6 (SaveImage)\'s images: no SetNode is named "missing". Fix it in ComfyUI and save the workflow again.'
        ]
      )
    })
  )
})
