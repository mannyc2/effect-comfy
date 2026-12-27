/** What cannot be converted, and what is said of it: every problem at once, each by its node. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record } from "effect"
import { EditorWorkflow } from "../../../src/workflow/index.ts"
import { bypassed, type Node, problemsOf, sent, socket, subgraph, workflowOf } from "./graphs.ts"

const { Problem } = EditorWorkflow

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
        Array.map(problems, (problem) => EditorWorkflow.describeProblem(problem)),
        [
          "Node 1 is a UpscaleModelLoader, which this server does not have. Install the custom node that provides it, or remove node 1. If it is installed, ComfyUI's log says why it does not work.",
          "Node 2 (ExampleDynamic) saved 2 widget values where its class has 0. Open it in ComfyUI and save it again.",
          "Node 3's text: the editor picks one option of each {a|b} at random here when it queues; write the text it should send.",
          "Node 4's filename_prefix: the editor fills in %date:…% patterns here when it queues; write the prefix it should send.",
          'Node 6\'s images: no SetNode is named "missing". Reconnect it in ComfyUI and save the workflow again.'
        ]
      )
    })
  )
})

describe("The text of a problem", () => {
  // Keyed by tag, so a new kind of problem does not type-check until its text is pinned here.
  const examples: {
    readonly [Tag in EditorWorkflow.Problem["_tag"]]: readonly [EditorWorkflow.Problem, string]
  } = {
    Malformed: [
      Problem.cases.Malformed.make({ message: "What `decode` says is wrong." }),
      "What `decode` says is wrong."
    ],
    GroupNodes: [
      Problem.cases.GroupNodes.make({}),
      "This workflow uses legacy group nodes. Open it in ComfyUI and save it again to turn them into subgraphs."
    ],
    UnknownNodeClass: [
      Problem.cases.UnknownNodeClass.make({ nodeId: "1", classType: "UpscaleModelLoader" }),
      "Node 1 is a UpscaleModelLoader, which this server does not have. Install the custom node that provides it, or remove node 1. If it is installed, ComfyUI's log says why it does not work."
    ],
    WidgetsMismatch: [
      Problem.cases.WidgetsMismatch.make({
        nodeId: "2",
        classType: "EmptyLatentImage",
        expected: 3,
        actual: 2
      }),
      "Node 2 (EmptyLatentImage) saved 2 widget values where its class has 3. Open it in ComfyUI and save it again."
    ],
    QueueTimeValue: [
      Problem.cases.QueueTimeValue.make({
        nodeId: "4",
        input: "filename_prefix",
        reason: "the editor fills in %date:…% patterns here when it queues; write the prefix it should send"
      }),
      "Node 4's filename_prefix: the editor fills in %date:…% patterns here when it queues; write the prefix it should send."
    ],
    Unresolved: [
      Problem.cases.Unresolved.make({
        nodeId: "6",
        input: "images",
        reason: 'no SetNode is named "missing"'
      }),
      'Node 6\'s images: no SetNode is named "missing". Reconnect it in ComfyUI and save the workflow again.'
    ],
    EditorOnlyClass: [
      Problem.cases.EditorOnlyClass.make({ nodeId: "3", classType: "Reroute" }),
      "Node 3 is a Reroute, the name of an editor-only class that replaces the server's in the editor and is never queued, so the editor cannot hold it."
    ],
    MalformedLink: [
      Problem.cases.MalformedLink.make({ nodeId: "2", input: "image" }),
      'Node 2\'s image holds a list that is not a link, and ComfyUI reads it as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0]. A list value is sent as { "__value__": [...] }, but for one text and one number, which ComfyUI reads as a link even there: write that number as text.'
    ],
    MissingSource: [
      Problem.cases.MissingSource.make({ nodeId: "2", input: "image", source: "7" }),
      "Node 2's image is linked to node 7, which this workflow does not have. Link it to a node that is there."
    ],
    MissingOutput: [
      Problem.cases.MissingOutput.make({
        nodeId: "2",
        input: "image",
        source: "1",
        sourceClass: "LoadImage",
        slot: 4,
        outputs: 2
      }),
      "Node 2's image is linked to output 4 of node 1 (LoadImage), which has outputs 0 to 1. Link it to an output that is there."
    ],
    Loop: [
      Problem.cases.Loop.make({ nodes: ["1", "2"] }),
      "Nodes 1, 2 feed each other in a loop, which ComfyUI cannot run. Remove one of the links."
    ],
    UnknownInput: [
      Problem.cases.UnknownInput.make({ nodeId: "3", classType: "KSampler", input: "seeds" }),
      'Node 3 sets "seeds", which KSampler does not have in the editor, so the editor would not send it. Remove it, or update the node to the version that has it.'
    ],
    Unplaceable: [
      Problem.cases.Unplaceable.make({
        nodeId: "2",
        input: "mask",
        reason: "it is a socket in the editor, which takes a link, not a value"
      }),
      "Node 2's mask: it is a socket in the editor, which takes a link, not a value."
    ]
  }

  it.each(Record.toEntries(examples))("says what is wrong and how to fix it: %s", (_kind, [problem, text]) => {
    assert.strictEqual(EditorWorkflow.describeProblem(problem), text)
  })
})
