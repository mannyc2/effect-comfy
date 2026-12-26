/** The nodes of the ComfyUI that the tests of sessions use (`FakeBridge`): their classes, and what each gives. */
import { Array, Effect, Option, Record, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"

export const Loader = Graph.node("Loader", {
  inputs: { name: Graph.file() },
  outputs: [
    ["MODEL", "MODEL"],
    ["CLIP", "CLIP"],
    ["VAE", "VAE"]
  ]
})
/** Gives how many times it has run, so that running twice shows. */
export const Count = Graph.node("Count", {
  inputs: { label: Graph.string({ default: "" }) },
  outputs: [["count", "INT"]]
})
export const Add = Graph.node("Add", {
  inputs: { a: Graph.int(), b: Graph.int({ default: 0 }) },
  outputs: [["sum", "INT"]]
})
/** Its samples have a NaN when the seed is 13. */
export const Sample = Graph.node("Sample", {
  inputs: { model: Graph.link("MODEL"), seed: Graph.int({ default: 1 }) },
  outputs: [["LATENT", "LATENT"]]
})
export const Decode = Graph.node("Decode", {
  inputs: { latent: Graph.link("LATENT") },
  outputs: [["IMAGE", "IMAGE"]]
})
/** Gives one output of each type that a program gets as it is, and the picture. */
export const Describe = Graph.node("Describe", {
  inputs: { image: Graph.link("IMAGE") },
  outputs: [
    ["width", "INT"],
    ["scale", "FLOAT"],
    ["caption", "STRING"],
    ["is_wide", "BOOLEAN"],
    ["image", "IMAGE"]
  ]
})
/** Gives as many pictures as `count` says. */
export const Paint = Graph.node("Paint", {
  inputs: { count: Graph.int({ default: 1 }) },
  outputs: [["IMAGE", "IMAGE"]]
})
/** Gives something else than the one `INT` its class says: a key of `odd`. */
export const Odd = Graph.node("Odd", { inputs: { gives: Graph.string() }, outputs: [["odd", "INT"]] })
export const Fail = Graph.node("Fail", { inputs: { after: Graph.opaque("*") }, outputs: [["INT", "INT"]] })
/** Saves a picture and has no outputs, as `SaveImage` had none. */
export const Save = Graph.node("Save", { inputs: { image: Graph.link("IMAGE") }, outputs: [] })
/** Saves a picture and gives it on, as `SaveImage` does now. */
export const SaveOn = Graph.node("SaveOn", {
  inputs: { image: Graph.link("IMAGE") },
  outputs: [["IMAGE", "IMAGE"]]
})

/** Runs until the test opens the `gate` of `FakeBridge`. */
export const Wait = Graph.node("Wait", { inputs: {}, outputs: [["count", "INT"]] })
/** As it runs, the add-on forgets every session, as when their leases end. */
export const Expire = Graph.node("Expire", { inputs: {}, outputs: [["count", "INT"]] })
/** As it runs, the add-on takes every step for one that its program gave up. */
export const GiveUp = Graph.node("GiveUp", { inputs: {}, outputs: [["count", "INT"]] })

/** What `Save` and `SaveOn` report. */
export const saved = { images: [FakeComfy.outputImage] }

/** A value of a node, as the add-on describes it. */
export interface Value extends Readonly<Record<string, unknown>> {
  readonly kind: string
}
/** What one output gives: a list, or none when it is blocked, as a switch blocks the way not taken. */
export type Slot = Option.Option<ReadonlyArray<Value>>

/** What a node gives for each output, and what it reports. */
export interface Ran {
  readonly outputs: ReadonlyArray<Slot>
  readonly report: Option.Option<typeof saved>
}

/** A node raised. */
export class NodeError extends Schema.TaggedError<NodeError, { readonly brand: unique symbol }>()("NodeError", {
  nodeId: Schema.String,
  exceptionType: Schema.String,
  message: Schema.String
}) {}

export const integer = (value: bigint | number): Value => ({ kind: "integer", integer: `${value}` })
export const text = (value: string): Value => ({ kind: "text", text: value })
export const tensor = (shape: ReadonlyArray<number>, nan = false): Value => ({
  kind: "tensor",
  type: "torch.Tensor",
  shape,
  dtype: "float32",
  device: "cpu",
  range: { min: 0, max: 1 },
  nan,
  infinite: false
})
const loaded = (type: string): Value => ({
  kind: "object",
  type,
  holds: { model: { kind: "network", type: "Net", parameters: 9, dtypes: ["float16"] } },
  more: 0
})

const odd: Readonly<Record<string, Slot>> = {
  several: Option.some([integer(1), integer(2)]),
  nothing: Option.none(),
  text: Option.some([text("seven")]),
  large: Option.some([integer(2n ** 60n)])
}

/** The inputs of a node that runs, by name. */
export type Given = (input: string) => Slot

const first = (slot: Slot) => Option.flatMap(slot, (values) => Array.head(values))
export const textOf = (slot: Slot): string =>
  Option.match(first(slot), { onNone: () => "", onSome: (value) => String(value["text"]) })
const numberOf = (slot: Slot): number =>
  Option.match(first(slot), { onNone: () => 0, onSome: (value) => Number(value["integer"]) })

const gives = (...values: ReadonlyArray<Value>): Ran => ({
  outputs: Array.map(values, (value) => Option.some([value])),
  report: Option.none()
})

/** What a node of each class does. `runs` is how many of its class have run, with this one. */
const behaviours: Readonly<Record<string, (given: Given, runs: number) => Ran>> = {
  Loader: () => gives(loaded("ModelPatcher"), loaded("CLIP"), loaded("VAE")),
  Count: (_, runs) => gives(integer(runs)),
  Wait: (_, runs) => gives(integer(runs)),
  Expire: (_, runs) => gives(integer(runs)),
  GiveUp: (_, runs) => gives(integer(runs)),
  Add: (given) => gives(integer(numberOf(given("a")) + numberOf(given("b")))),
  Sample: (given) =>
    gives({
      kind: "record",
      type: "dict",
      entries: { samples: tensor([1, 4, 8, 8], numberOf(given("seed")) === 13) },
      more: 0
    }),
  Decode: () => gives(tensor([1, 64, 64, 3])),
  Describe: (given) => {
    const { outputs, report } = gives(integer(512), { kind: "number", number: 0.5 }, text("a hill"), {
      kind: "boolean",
      boolean: true
    })
    return { outputs: [...outputs, given("image")], report }
  },
  Paint: (given) => gives(tensor([numberOf(given("count")), 8, 8, 3])),
  Odd: (given) => ({
    outputs: [Option.flatten(Record.get(odd, textOf(given("gives"))))],
    report: Option.none()
  }),
  Save: () => ({ outputs: [], report: Option.some(saved) }),
  SaveOn: (given) => ({ outputs: [given("image")], report: Option.some(saved) })
}

/** Runs a node of one of the classes above. */
export const runNode = (options: {
  readonly nodeId: string
  readonly classType: string
  readonly given: Given
  readonly runs: number
}): Effect.Effect<Ran, NodeError> =>
  Option.match(Record.get(behaviours, options.classType), {
    onNone: () =>
      Effect.fail(new NodeError({ nodeId: options.nodeId, exceptionType: "RuntimeError", message: "No such sampler" })),
    onSome: (behaviour) => Effect.succeed(behaviour(options.given, options.runs))
  })

const renaming = (from: string, to: string, input: string) => ({
  new_node_id: to,
  old_node_id: from,
  old_widget_ids: null,
  input_mapping: [{ new_id: input, old_id: input }],
  output_mapping: null
})

/** `GET /node_replacements`: two classes that ComfyUI has under another name. */
export const nodeReplacements = {
  OldSave: [renaming("OldSave", "Save", "image")],
  OldPaint: [renaming("OldPaint", "Paint", "count")]
}

/**
 * The classes that ComfyUI runs a node of though nothing reads it. It leaves a
 * node of any other class out without a word.
 */
export const outputNodes = ["Save", "SaveOn", "EffectComfyStep"]

/** `GET /object_info`, of the two classes that a session asks about. */
export const objectInfo = {
  Paint: { name: "Paint", output_node: false, input: {}, output: ["IMAGE"] },
  Save: { name: "Save", output_node: true, input: {}, output: [] }
}
