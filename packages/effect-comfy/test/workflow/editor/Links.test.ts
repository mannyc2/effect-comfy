/**
 * What an input reads once the editor queues a workflow: through muted and
 * bypassed nodes, subgraphs, and the nodes that only the editor has.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record } from "effect"
import { EditorWorkflow, WorkflowProblem } from "../../../src/workflow/index.ts"
import { classOf } from "../../classes.ts"
import {
  bypassed,
  type From,
  muted,
  type Node,
  outside,
  problemsOf,
  samples,
  sent,
  socket,
  subgraph,
  widget,
  workflowOf
} from "./graphs.ts"

const Problem = WorkflowProblem.WorkflowProblem

const load: Node = { type: "LoadImage", outputs: ["IMAGE", "MASK"], values: ["cat.png", "image"] }
const save = (from?: From): Node => ({
  type: "SaveImage",
  inputs: { images: socket("IMAGE", from) },
  values: ["out"]
})
const reroute = (from: From): Node => ({ type: "Reroute", inputs: { "": socket("*", from) }, outputs: ["*"] })
const latent = (from: From, width: number): Node => ({
  type: "EmptyLatentImage",
  inputs: { width: widget("INT", from) },
  outputs: ["LATENT"],
  values: [width, 512, 1]
})

// Bypassed, it has no image to pass on, but its latent is beside its output.
const bypassedDecode = (from: From): Node => ({
  type: "Decode",
  mode: bypassed,
  inputs: { samples: socket("LATENT", from), vae: socket("VAE") },
  outputs: ["IMAGE"]
})
const any = (from: From): Node => ({ type: "Any", inputs: { source: socket("*", from) } })
const scale = (from: From): Node => ({
  type: "ImageScaleBy",
  inputs: { image: socket("IMAGE", from) },
  outputs: ["IMAGE"],
  values: ["area", 3, false]
})
const instance = (type: string, from: From, mode?: number): Node => ({
  type,
  inputs: { image: socket("IMAGE", from) },
  outputs: ["IMAGE"],
  ...(mode === undefined ? {} : { mode })
})
const around = (id: string, at: number, node: Node) =>
  subgraph(id, { image: "IMAGE" }, { IMAGE: ["IMAGE", [at, 0]] }, { [at]: node })

// The workflow with one more input, by its node and place, that names a link.
const naming = (workflow: ReturnType<typeof workflowOf>, node: number, slot: number, link: number) => ({
  ...workflow,
  nodes: Array.map(workflow.nodes, (each) =>
    each.id === node
      ? { ...each, inputs: Array.map(each.inputs, (input, at) => (at === slot ? { ...input, link } : input)) }
      : each
  )
})

const primitive = (mode?: number): Node => ({
  type: "PrimitiveNode",
  outputs: ["INT"],
  values: [768, "fixed"],
  ...(mode === undefined ? {} : { mode })
})
const pass = (from: From, mode?: number): Node => ({
  type: "PassInt",
  inputs: { value: socket("INT", from) },
  outputs: ["INT"],
  ...(mode === undefined ? {} : { mode })
})

const loaded = { image: "cat.png" }
const savedFrom = (...images: ReadonlyArray<string | number>) => ({ images, filename_prefix: "out" })
const savedNothing = { filename_prefix: "out" }

// Classes that a bypassed node can be of. `Join` has two texts and a third.
const passing = Effect.gen(function* () {
  return {
    ...(yield* samples),
    Latent: yield* classOf("Latent", {}, { output: ["LATENT"] }),
    Text: yield* classOf("Text", {}, { output: ["STRING"] }),
    Decode: yield* classOf("Decode", { samples: ["LATENT"], vae: ["VAE"] }, { output: ["IMAGE"] }),
    Scale: yield* classOf("Scale", { image: ["IMAGE"] }, { output: ["IMAGE"] }),
    Join: yield* classOf(
      "Join",
      { string_a: ["STRING", {}], string_b: ["STRING", {}], delimiter: ["STRING", {}] },
      { output: ["STRING"] }
    ),
    Blend: yield* classOf("Blend", { mask: ["MASK"], image: ["IMAGE"], other: ["IMAGE,MASK"] }, { output: ["IMAGE"] }),
    Match: yield* classOf(
      "Match",
      { either: ["COMFY_MATCHTYPE_V3", { template: { allowed_types: "*" } }] },
      { output: ["*"] }
    ),
    Any: yield* classOf("Any", { source: ["*"] }),
    Show: yield* classOf("Show", { text: ["STRING", {}] })
  }
})

describe("A bypassed node", () => {
  it.effect.each<readonly [passes: string, node: Node, output: number, reads: unknown]>([
    [
      "the input beside the output, when its type fits",
      { type: "Scale", inputs: { image: socket("IMAGE", [1, 0]) }, outputs: ["IMAGE"] },
      0,
      ["1", 0]
    ],
    [
      "or else the first of the very type",
      {
        type: "Blend",
        inputs: { mask: socket("MASK", [1, 1]), image: socket("IMAGE", [1, 0]), other: socket("IMAGE,MASK", [2, 0]) },
        outputs: ["IMAGE"]
      },
      0,
      ["1", 0]
    ],
    [
      "nothing, when that one is not linked",
      {
        type: "Blend",
        inputs: { mask: socket("MASK", [1, 1]), image: socket("IMAGE"), other: socket("IMAGE,MASK", [2, 0]) },
        outputs: ["IMAGE"]
      },
      0,
      undefined
    ],
    [
      "nothing, when no input has the type",
      { type: "Decode", inputs: { samples: socket("LATENT", [3, 0]), vae: socket("VAE") }, outputs: ["IMAGE"] },
      0,
      undefined
    ]
  ])("passes on %s", ([, node, output, reads]) =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({
          1: load,
          2: { ...load, values: ["dog.png", "image"] },
          3: { type: "Latent", outputs: ["LATENT"] },
          8: { ...node, mode: bypassed },
          9: save([8, output])
        }),
        yield* passing
      )
      assert.deepStrictEqual(api["9"]?.["images"], reads)
      assert.isFalse(Record.has(api, "8"))
    })
  )

  // Export, and the workflow in a PNG, leave out the socket of a widget that
  // nothing is linked to. Opening the file gives the node all of them again.
  const text: Node = { type: "Text", outputs: ["STRING"] }
  const show: Node = { type: "Show", inputs: { text: widget("STRING", [8, 0]) }, values: ["own text"] }
  it.effect.each<readonly [node: string, all: NonNullable<Node["inputs"]>, reads: unknown]>([
    [
      "a widget before the linked one",
      { string_a: widget("STRING"), string_b: widget("STRING", [1, 0]), delimiter: widget("STRING") },
      "own text"
    ],
    [
      "a widget after the linked one",
      { string_a: widget("STRING", [1, 0]), string_b: widget("STRING"), delimiter: widget("STRING") },
      ["1", 0]
    ]
  ])("passes on the same from an exported file as from a saved one: %s", ([, all, reads]) =>
    Effect.gen(function* () {
      const linked = Record.filter(all, ({ from }) => from !== undefined)
      const both = yield* Effect.forEach([all, linked], (inputs) =>
        Effect.flatMap(passing, (specs) =>
          sent(
            workflowOf({
              1: text,
              8: { type: "Join", mode: bypassed, inputs, outputs: ["STRING"], values: ["", "", ""] },
              9: show
            }),
            specs
          )
        )
      )
      assert.deepStrictEqual(
        Array.map(both, (api) => api["9"]),
        [{ text: reads }, { text: reads }]
      )
    })
  )

  const link = ["STRING", { forceInput: true }]
  const field = ["STRING", {}]
  it.effect.each<
    readonly [order: string, required: Readonly<Record<string, unknown>>, node: Partial<Node>, reads: unknown]
  >([
    [
      "its class's, though an older editor saved the plain ones first",
      { text: field, prefix: link },
      { inputs: { prefix: socket("STRING", [1, 0]), text: widget("STRING", [2, 0]) }, values: ["", ""] },
      ["2", 0]
    ],
    [
      "those that a list has grown in its place",
      {
        parts: ["COMFY_AUTOGROW_V3", { template: { input: { required: { part: link } }, prefix: "part", min: 1 } }],
        last: link
      },
      { inputs: { "parts.part0": socket("STRING", [1, 0]), last: socket("STRING", [2, 0]) } },
      ["1", 0]
    ],
    // The caption is not in the file, as nothing is linked to it.
    [
      "those of an option after its choice",
      {
        mode: ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "own", inputs: { required: { caption: field } } }] }],
        text: field
      },
      { inputs: { text: widget("STRING", [1, 0]) }, values: ["own", "", ""] },
      "own text"
    ]
  ])("counts its sockets in the order the editor makes them: %s", ([, required, node, reads]) =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({ 1: text, 2: text, 8: { type: "Own", mode: bypassed, outputs: ["STRING"], ...node }, 9: show }),
        { ...(yield* passing), Own: yield* classOf("Own", required, { output: ["STRING"] }) }
      )
      assert.deepStrictEqual(api["9"], { text: reads })
    })
  )

  it.effect("passes on its own sockets as the file has them when the server lacks its class", () =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({
          1: text,
          8: { type: "Gone", mode: bypassed, inputs: { b: widget("STRING", [1, 0]) }, outputs: ["STRING"] },
          9: show
        }),
        yield* passing
      )
      assert.deepStrictEqual(api["9"], { text: ["1", 0] })
    })
  )
})

describe("An input of any type", () => {
  it.effect("gets what is beside the output of a bypassed node, whatever its type", () =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({ 1: { type: "Latent", outputs: ["LATENT"] }, 2: bypassedDecode([1, 0]), 9: any([2, 0]) }),
        yield* passing
      )
      assert.deepStrictEqual(api["9"], { source: ["1", 0] })
    })
  )

  it.effect.each<readonly [input: string, node: Node]>([
    ["is of one type", { type: "Scale", inputs: { image: socket("IMAGE", [2, 0]) }, outputs: ["IMAGE"] }],
    // The file has the type that the input has taken from what is linked.
    ["has become of one", { type: "Match", inputs: { either: socket("IMAGE", [2, 0]) }, outputs: ["IMAGE"] }]
  ])("gets nothing of another type from behind a second one, whose own input %s", ([, second]) =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({
          1: { type: "Latent", outputs: ["LATENT"] },
          2: bypassedDecode([1, 0]),
          3: { ...second, mode: bypassed },
          9: any([3, 0])
        }),
        yield* passing
      )
      assert.deepStrictEqual(api["9"], {})
    })
  )

  it.effect("gets nothing from a bypassed list, whose own socket is before those it has grown", () =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({
          1: { type: "Latent", outputs: ["LATENT"] },
          2: { type: "List", mode: bypassed, inputs: { "all.item0": socket("LATENT", [1, 0]) }, outputs: ["LATENT"] },
          9: any([2, 0])
        }),
        {
          ...(yield* passing),
          List: yield* classOf(
            "List",
            { all: ["COMFY_AUTOGROW_V3", { template: { input: { required: { item: ["LATENT"] } }, prefix: "item" } }] },
            { output: ["LATENT"] }
          )
        }
      )
      assert.deepStrictEqual(api["9"], {})
    })
  )

  it.effect.each<readonly [reads: string, type: string, inside: Readonly<Record<number, Node>>, read: unknown]>([
    ["the type of the subgraph's input", "IMAGE", { 4: any([outside, 0]) }, {}],
    ["any type, when that input has any", "*", { 4: any([outside, 0]) }, { source: ["1", 0] }],
    [
      "its own type through a Reroute, which takes it along",
      "IMAGE",
      { 4: any([5, 0]), 5: reroute([outside, 0]) },
      { source: ["1", 0] }
    ]
  ])("in a subgraph looks outside for %s", ([, type, inside, read]) =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf(
          {
            1: { type: "Latent", outputs: ["LATENT"] },
            2: bypassedDecode([1, 0]),
            3: { type: "inner", inputs: { given: socket(type, [2, 0]) } }
          },
          [subgraph("inner", { given: type }, {}, inside)]
        ),
        yield* passing
      )
      assert.deepStrictEqual(api["3:4"], read)
    })
  )

  it.effect("in a subgraph of a subgraph looks for the type of the outermost input it reads", () =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf(
          {
            1: { type: "Latent", outputs: ["LATENT"] },
            2: bypassedDecode([1, 0]),
            3: { type: "outer", inputs: { given: socket("IMAGE", [2, 0]) } }
          },
          [
            subgraph(
              "outer",
              { given: "IMAGE" },
              {},
              { 4: { type: "inner", inputs: { given: socket("*", [outside, 0]) } } }
            ),
            subgraph("inner", { given: "*" }, {}, { 5: any([outside, 0]) })
          ]
        ),
        yield* passing
      )
      assert.deepStrictEqual(api["3:4:5"], {})
    })
  )
})

describe("A muted node", () => {
  it.effect("is left out, with the inputs that read it", () =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({ 1: { ...load, mode: muted }, 8: { ...save([1, 0]), mode: muted }, 9: save([1, 0]) })
      )
      assert.deepStrictEqual(api, { "9": savedNothing })
    })
  )
})

describe("A subgraph's node", () => {
  it.effect("is read past when bypassed, though its inside still runs unless it is in the root graph", () =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({ 1: load, 2: instance("outer", [1, 0]), 4: instance("inner", [2, 0], bypassed), 9: save([4, 0]) }, [
          around("outer", 5, instance("inner", [outside, 0], bypassed)),
          around("inner", 6, scale([outside, 0]))
        ])
      )
      assert.deepStrictEqual(Record.keys(api), ["1", "9", "2:5:6"])
      assert.deepStrictEqual(api["2:5:6"]?.["image"], ["1", 0])
      assert.deepStrictEqual(api["9"], savedFrom("1", 0))
    })
  )
})

describe("A link that an input names", () => {
  it.effect("is followed only when it ends there", () =>
    Effect.gen(function* () {
      // Link 1 ends at node 9.
      const api = yield* sent(naming(workflowOf({ 1: load, 8: save(), 9: save([1, 0]) }), 8, 0, 1))
      assert.deepStrictEqual([api["8"], api["9"]], [savedNothing, savedFrom("1", 0)])
    })
  )

  it.effect("leaves the widget of a subgraph's node its value when the file does not have it", () =>
    Effect.gen(function* () {
      const inner = subgraph("size", { width: "INT" }, {}, { 8: latent([outside, 0], 320) })
      const size: Node = { type: "size", inputs: { width: widget("INT") }, values: [640] }
      const api = yield* sent(naming(workflowOf({ 2: size }, [inner]), 2, 0, 99))
      assert.deepStrictEqual(api, { "2:8": { width: 640, height: 512, batch_size: 1 } })
    })
  )
})

describe("A link into an input that the class does not declare", () => {
  it.effect.each<readonly [node: string, node: Node, sends: unknown]>([
    [
      "is taken off a widget of ComfyUI's own class, as the editor does",
      { type: "EmptyLatentImage", inputs: { frames: widget("INT", [1, 0]) } },
      { width: 512, height: 512, batch_size: 1 }
    ],
    [
      "is sent for a node pack's, whose script can make such widgets",
      { type: "ExampleDynamic", inputs: { frames: widget("INT", [1, 0]) } },
      { frames: ["1", 0] }
    ],
    [
      "is sent when a dynamic input of the class grew it",
      { type: "ExampleDynamic", inputs: { "values.value0": socket("*", [1, 0]) } },
      { "values.value0": ["1", 0] }
    ]
  ])("%s", ([, node, sends]) =>
    Effect.gen(function* () {
      const api = yield* sent(workflowOf({ 1: load, 2: node }))
      assert.deepStrictEqual(api["2"], sends)
    })
  )
})

describe("A Reroute", () => {
  it.effect("is followed, however many there are in a row", () =>
    Effect.gen(function* () {
      const chain = Record.fromEntries(
        Array.makeBy(300, (n) => [`${10 + n}`, reroute([n === 0 ? 1 : 9 + n, 0])] as const)
      )
      const api = yield* sent(workflowOf({ ...chain, 1: load, 9: save([309, 0]) }))
      assert.deepStrictEqual(api, { "1": loaded, "9": savedFrom("1", 0) })
    })
  )

  it.effect("is a problem when it leads back to itself", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* problemsOf(workflowOf({ 2: reroute([3, 0]), 3: reroute([2, 0]), 9: save([3, 0]) })),
        [
          Problem.cases.Unresolved.make({
            nodeId: "9",
            classType: "SaveImage",
            input: "images",
            reason: "its links form a loop"
          })
        ]
      )
    })
  )

  it.effect("is the editor's own, though the server has a class of its name", () =>
    Effect.gen(function* () {
      const specs = { ...(yield* samples), Reroute: yield* classOf("Reroute", { value: ["*"] }, { output: ["*"] }) }
      const api = yield* sent(workflowOf({ 1: load, 2: reroute([1, 0]), 9: save([2, 0]) }), specs)
      assert.deepStrictEqual(api, { "1": loaded, "9": savedFrom("1", 0) })
    })
  )
})

const setNode = (name: string, from: From): Node => ({
  type: "SetNode",
  inputs: { IMAGE: socket("IMAGE", from) },
  values: [name]
})
const getNode = (name: string, mode = 0): Node => ({ type: "GetNode", mode, outputs: ["IMAGE"], values: [name] })

describe("A GetNode", () => {
  it.effect.each<readonly [mode: string, value: number, reads: Readonly<Record<string, unknown>>]>([
    ["when active", 0, savedFrom("1", 0)],
    // KJNodes has it say that it is active while the editor queues.
    ["when bypassed", bypassed, savedFrom("1", 0)],
    ["but not when muted", muted, savedNothing]
  ])("gives what the SetNode of its name was given, %s", ([, mode, reads]) =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({
          1: load,
          2: setNode("photo", [1, 0]),
          3: getNode("photo", mode),
          9: save([3, 0])
        })
      )
      assert.deepStrictEqual(api, { "1": loaded, "9": reads })
    })
  )

  it.effect("finds that SetNode in the graphs around its subgraph too, the nearest first", () =>
    Effect.gen(function* () {
      const api = yield* sent(
        workflowOf({ 1: load, 2: setNode("photo", [1, 0]), 3: setNode("other", [1, 0]), 4: { type: "outer" } }, [
          subgraph("outer", {}, {}, { 5: load, 6: setNode("other", [5, 0]), 7: { type: "inner" } }),
          subgraph("inner", {}, {}, { 8: getNode("photo"), 9: save([8, 0]), 10: getNode("other"), 11: save([10, 0]) })
        ])
      )
      assert.deepStrictEqual(api, {
        "1": loaded,
        "4:5": loaded,
        "4:7:9": savedFrom("1", 0),
        "4:7:11": savedFrom("4:5", 0)
      })
    })
  )
})

describe("A PrimitiveNode", () => {
  it.effect.each<readonly [mode: string, value: number]>([
    ["active", 0],
    ["muted", muted],
    ["bypassed", bypassed]
  ])("puts its value into the widgets it is linked to: %s", ([, mode]) =>
    Effect.gen(function* () {
      const api = yield* sent(workflowOf({ 1: primitive(mode), 2: latent([1, 0], 512) }))
      assert.deepStrictEqual(api, { "2": { width: 768, height: 512, batch_size: 1 } })
    })
  )

  // The editor fills in a date and another widget's value, and leaves ComfyUI the rest.
  it.effect.each<readonly [text: string, fills: boolean, sends: string | null]>([
    ["%date:yyyy-MM-dd%/cat", true, null],
    ["%KSampler.seed%", true, null],
    ["%year%/cat", true, "%year%/cat"],
    ["%date:yyyy-MM-dd%/cat", false, "%date:yyyy-MM-dd%/cat"]
  ])("sends %s, when it fills patterns in (%s), as %s", ([text, fills, sends]) =>
    Effect.gen(function* () {
      const workflow = workflowOf({
        1: {
          type: "PrimitiveNode",
          outputs: ["STRING"],
          values: [text],
          properties: { "Run widget replace on values": fills }
        },
        2: { type: "Show", inputs: { text: widget("STRING", [1, 0]) }, values: ["a"] }
      })
      const specs = yield* passing
      if (sends === null) {
        const [problem, ...others] = yield* problemsOf(workflow, specs)
        assert.isTrue(Problem.guards.Unresolved(problem))
        assert.isEmpty(others)
      } else {
        assert.deepStrictEqual(yield* sent(workflow, specs), { "2": { text: sends } })
      }
    })
  )

  it.effect("puts it nowhere else: what it reaches through another node keeps its own value", () =>
    Effect.gen(function* () {
      const specs = {
        ...(yield* samples),
        PassInt: yield* classOf("PassInt", { value: ["INT", { forceInput: true }] }, { output: ["INT"] })
      }
      const api = yield* sent(
        workflowOf(
          {
            1: primitive(),
            2: reroute([1, 0]),
            3: latent([2, 0], 640),
            4: { type: "size", inputs: { width: widget("INT", [1, 0]) } },
            5: pass([1, 0], bypassed),
            6: latent([5, 0], 256),
            // A socket with no widget takes nothing from it.
            7: pass([1, 0])
          },
          [subgraph("size", { width: "INT" }, {}, { 8: latent([outside, 0], 320) })]
        ),
        specs
      )
      assert.deepStrictEqual(
        Record.map(api, (inputs) => inputs["width"]),
        { "3": 640, "4:8": 320, "6": 256, "7": undefined }
      )
    })
  )
})

describe("A class that only the editor has", () => {
  const relay = workflowOf({
    1: load,
    2: { type: "Relay", inputs: { in: socket("IMAGE", [1, 0]) }, outputs: ["IMAGE"] },
    9: save([2, 0])
  })

  it.effect("is unknown until VirtualNodes says what it does", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* problemsOf(relay), [
        Problem.cases.UnknownNodeClass.make({ nodeId: "2", classType: "Relay" })
      ])
      const api = yield* Effect.provideService(sent(relay), EditorWorkflow.VirtualNodes, {
        ...EditorWorkflow.builtinVirtualNodes,
        Relay: (node) => EditorWorkflow.Resolution.cases.Follow.make({ nodeId: node.id, input: 0 })
      })
      assert.deepStrictEqual(api, { "1": loaded, "9": savedFrom("1", 0) })
    })
  )
})
