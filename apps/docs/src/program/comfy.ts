/**
 * The ComfyUI that a program in the page calls: the library's own fake one,
 * at the pace of a small model on a good card. It refuses what ComfyUI
 * refuses, and skips the nodes that it has already run. It has no model: it
 * answers with the picture whose prompt is most like yours, and in place of a
 * language model with what `writer.ts` has.
 */
import {
  Array,
  Context,
  Duration,
  Effect,
  Formatter,
  HashMap,
  Layer,
  Number,
  Option,
  Predicate,
  Record,
  Ref,
  Schema,
  String
} from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { ApiWorkflow, EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { pictureOf } from "./pictures.ts"
import { refusalOf } from "./refusal.ts"
import { writes } from "./writer.ts"

/** What the site has at an address of its own: the pictures, and the files that programs read. */
export class Shelf extends Context.Service<Shelf, { readonly bytes: (address: string) => Effect.Effect<Uint8Array> }>()(
  "docs/program/Shelf"
) {}

/** A node of a prompt: its class, and the type of what it makes. */
export interface Work {
  readonly name: string
  readonly type: string
}
/** A prompt as one of them takes it. */
export interface Prompt {
  readonly id: string
  readonly server: string
  readonly workflow: ApiWorkflow.ApiWorkflow
  readonly works: Record.ReadonlyRecord<string, Work>
  /** The nodes that it doesn't run again. */
  readonly kept: ReadonlyArray<string>
  /** The address of the picture that it answers with. */
  readonly picture: string
}
/** Hears of each prompt that one of them takes, before it starts on it. */
export const Taken = Context.Reference<(prompt: Prompt) => void>("docs/program/Taken", {
  defaultValue: () => () => {}
})

/** What there is in it when it starts. */
export const Contents = Schema.Struct({
  classes: NodeSpec.ObjectInfo,
  /** The files in each folder of models. */
  models: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  /** The workflows that someone saved, by their paths. */
  saved: Schema.Record(Schema.String, EditorWorkflow.EditorWorkflow),
  /** The pictures in its input folder, each with its address on the site. */
  input: Schema.Record(Schema.String, Schema.String)
})
export type Contents = typeof Contents.Type

/** Where the build writes it. */
export const contentsAt = "/data/comfy.json"

const stats = {
  system: {
    os: "linux",
    python_version: "3.12.16",
    embedded_python: false,
    comfyui_version: "0.48.0",
    pytorch_version: "2.15.0+cu128",
    argv: ["main.py"],
    ram_total: 67_000_000_000,
    ram_free: 50_000_000_000
  },
  devices: [
    {
      name: "cuda:0 NVIDIA GeForce RTX 4090",
      type: "cuda",
      index: 0,
      vram_total: 25_757_220_864,
      vram_free: 22_548_578_304,
      torch_vram_total: 0,
      torch_vram_free: 0
    }
  ]
}

type Node = ApiWorkflow.ApiWorkflow[string]

const milliseconds: Record.ReadonlyRecord<string, number> = {
  CheckpointLoaderSimple: 560,
  UNETLoader: 420,
  CLIPLoader: 260,
  VAELoader: 120,
  CLIPTextEncode: 130,
  EmptyLatentImage: 40,
  EmptySD3LatentImage: 40,
  VAEDecode: 340,
  SaveImage: 140,
  TextGenerateV2: 1800,
  PreviewAny: 20
}
const usual = 120
const sampled = { all: 2600, least: 30, most: 180 }
const readNodes = Schema.decodeUnknownEffect(ApiWorkflow.ApiWorkflow)
const isInt = Schema.is(Schema.Int)
const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Int]))

const isSaver = ({ class_type: type }: Node): boolean => type === "SaveImage" || type === "PreviewImage"
const countOf = ({ inputs }: Node): Option.Option<number> =>
  Option.filter(Record.get(inputs, "steps"), (each) => isInt(each))

const textIn = (workflow: ApiWorkflow.ApiWorkflow): string =>
  Array.join(
    Array.flatMap(Record.values(workflow), ({ class_type: type, inputs }) =>
      type === "SaveImage" ? [] : Array.filter(Record.values(inputs), (each) => Predicate.isString(each))
    ),
    " "
  )

/** What each node shows that has a language model's answer to show. */
const answersIn = (workflow: ApiWorkflow.ApiWorkflow) =>
  Record.getSomes(
    Record.map(workflow, ({ class_type: type, inputs }) =>
      Option.gen(function* () {
        const [id, output] = yield* Option.filter(Record.get(inputs, "source"), (each) => isLink(each))
        const { class_type: writer, inputs: asked } = yield* Record.get(workflow, id)
        const textOf = (name: string) =>
          Option.getOrElse(
            Option.filter(Record.get(asked, name), (each) => Predicate.isString(each)),
            () => ""
          )
        return type === "PreviewAny" && writer === "TextGenerateV2"
          ? { text: [output === 0 ? writes(textOf("system_prompt"), textOf("prompt")) : ""] }
          : yield* Option.none()
      })
    )
  )

/** How many pixels the largest picture in it has. */
const pixelsIn = (workflow: ApiWorkflow.ApiWorkflow): number =>
  Array.reduce(Record.values(workflow), 0, (most, { inputs }) => {
    const side = (name: string) =>
      Option.getOrElse(
        Option.filter(Record.get(inputs, name), (each) => Predicate.isNumber(each)),
        () => 0
      )
    return Math.max(most, side("width") * side("height"))
  })
/** What its memory holds with nothing else in it, and with the models that it keeps there. */
const room = { empty: 2048 * 2048, usual: 1536 * 1536 }

/** How long each node takes, and each step of one that has steps, with what it shows by then. */
const playsOf = (workflow: ApiWorkflow.ApiWorkflow, previews: ReadonlyArray<Uint8Array>) => {
  const nodes = Record.toEntries(workflow)
  const sampling = Array.filter(nodes, ([, node]) => Option.isSome(countOf(node)))
  const others = Array.filter(nodes, ([, node]) => Option.isNone(countOf(node)))
  return {
    takes: Record.fromEntries(
      Array.map(others, ([id, { class_type: type }]) => {
        const lasts = Option.getOrElse(Record.get(milliseconds, type), () => usual)
        return [id, Duration.millis(lasts)] as const
      })
    ),
    progress: Record.fromEntries(
      Array.map(sampling, ([id, node]) => {
        const steps = Option.getOrElse(countOf(node), () => 1)
        const takes = Duration.millis(
          Number.clamp(sampled.all / steps, { minimum: sampled.least, maximum: sampled.most })
        )
        return [
          id,
          Array.makeBy(steps, (index) => ({
            value: index + 1,
            max: steps,
            takes,
            ...Option.match(Array.get(previews, Math.floor((index / steps) * previews.length)), {
              onNone: () => ({}),
              onSome: (image) => ({ preview: { format: "jpeg" as const, image } })
            })
          }))
        ] as const
      })
    )
  }
}

/** The type of what a class makes. */
const typeOf = (classes: Contents["classes"], name: string): string =>
  Option.getOrElse(
    Option.flatMap(Record.get(classes, name), ({ output }) =>
      Option.filter(Array.head(output), (each) => Predicate.isString(each))
    ),
    () => "*"
  )

/** A node with all that it comes from: when that is the same again, so is what it makes. */
const signatureOf = (workflow: ApiWorkflow.ApiWorkflow, id: string): string =>
  Option.match(Record.get(workflow, id), {
    onNone: () => id,
    onSome: ({ class_type: type, inputs }) =>
      Formatter.format([
        type,
        Array.map(Record.toEntries(inputs), ([name, value]) => [
          name,
          Array.isArray(value) && Predicate.isString(value[0]) ? [signatureOf(workflow, value[0]), value[1]] : value
        ])
      ])
  })

/** Puts the site's own workflows where the fake has some for tests. */
const saveAll = Effect.fnUntraced(function* (saved: Contents["saved"]) {
  const comfy = yield* ComfyClient.ComfyClient
  const before = yield* comfy("ListWorkflows")
  yield* Effect.forEach(before, ({ path }) => comfy("DeleteWorkflow", { path }), { concurrency: 8 })
  yield* Effect.forEach(
    Record.toEntries(saved),
    ([path, workflow]) => comfy("SaveWorkflow", { path: ComfySchema.WorkflowPath.make(path), workflow }),
    { concurrency: 8 }
  )
})

/** Where a node saves its picture, and how the name begins: what a preview shows is kept only until a restart. */
const placeOf = ({ class_type: type, inputs }: Node) => {
  if (type === "PreviewImage") {
    return { subfolder: "", prefix: "ComfyUI_temp_wkpqz", type: "temp" as const }
  }
  const given = Option.getOrElse(
    Option.filter(Record.get(inputs, "filename_prefix"), (each) => Predicate.isString(each)),
    () => "ComfyUI"
  )
  const parts = String.split(given, "/")
  return {
    subfolder: Array.join(Array.dropRight(parts, 1), "/"),
    prefix: Array.lastNonEmpty(parts),
    type: "output" as const
  }
}

const readContents = Schema.decodeEffect(Schema.fromJsonString(Contents))

/** One of them, at the server that it is given, for those who call it by an address. */
export const layerAt = (baseUrl: URL) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { bytes } = yield* Shelf
      const taken = yield* Taken
      const { classes, input, models, saved } = yield* Effect.orDie(
        Effect.flatMap(bytes(contentsAt), (each) => readContents(new TextDecoder().decode(each)))
      )
      const files = yield* Effect.forEach(Record.toEntries(input), ([filename, address]) =>
        Effect.map(bytes(address), (each) => ({
          file: { filename, subfolder: "", type: "input" as const },
          bytes: each
        }))
      )
      /** How many files there are of each name. */
      const counts = yield* Ref.make(HashMap.empty<string, number>())
      /** The file of each node that ran, by its signature, and how many runs had been stopped by then. */
      const made = yield* Ref.make(
        HashMap.empty<string, { readonly file: Option.Option<ComfySchema.ImageRef>; readonly stopped: number }>()
      )
      const fake = FakeComfy.layerWith({
        objectInfo: classes,
        models,
        systemStats: stats,
        files,
        onPrompt: (prompt) =>
          Effect.gen(function* () {
            const workflow = yield* Effect.orDie(readNodes(prompt.workflow))
            const refusal = refusalOf(classes, workflow)
            if (Option.isSome(refusal)) {
              return refusal.value
            }
            const shown = pictureOf(textIn(workflow))
            const plays = playsOf(workflow, yield* Effect.forEach(shown.previews, (address) => bytes(address)))
            const pixels = pixelsIn(workflow)
            const picture = yield* bytes(shown.href)
            // Nothing below waits: of prompts that come at once, each finds what the one before it made.
            const { posted } = yield* FakeComfy.Fake
            const freed = yield* posted("/free")
            // What a run that was stopped had made isn't told apart from what it hadn't.
            const stopped = (yield* posted("/interrupt")).length
            const before = yield* Ref.get(made)
            const nodes = Array.map(Record.toEntries(workflow), ([id, node]) => {
              const signature = signatureOf(workflow, id)
              const known = Option.filter(HashMap.get(before, signature), (each) => each.stopped === stopped)
              return { id, node, signature, known: Option.map(known, ({ file }) => file) }
            })
            const kept = Array.map(
              Array.filter(nodes, ({ known }) => Option.isSome(known)),
              ({ id }) => id
            )
            taken({
              id: prompt.promptId,
              server: baseUrl.host,
              workflow,
              works: Record.map(workflow, ({ class_type: name }) => ({ name, type: typeOf(classes, name) })),
              kept,
              picture: shown.href
            })
            if (pixels > room.empty || (pixels > room.usual && freed.length === 0)) {
              const [sampler = ""] = Record.keys(plays.progress)
              return FakeComfy.Outcome.cases.Fail.make({
                takes: { ...plays.takes, [sampler]: Duration.millis(400) },
                nodeId: sampler,
                exceptionType: "torch.OutOfMemoryError",
                message: "Allocation on device 0 would exceed allowed memory. (out of memory)"
              })
            }
            const now = yield* Effect.forEach(nodes, ({ id, known, node, signature }) =>
              Effect.gen(function* () {
                if (Option.isSome(known)) {
                  return { id, signature, file: known.value }
                }
                if (!isSaver(node)) {
                  return { id, signature, file: Option.none<ComfySchema.ImageRef>() }
                }
                const { prefix, subfolder, type } = placeOf(node)
                const place = `${subfolder}/${prefix}`
                const number = yield* Ref.modify(counts, (all) => {
                  const next = Option.getOrElse(HashMap.get(all, place), () => 0) + 1
                  return [next, HashMap.set(all, place, next)]
                })
                const filename = `${prefix}_${String.padStart(`${number}`, 5, "0")}_.png`
                return { id, signature, file: Option.some({ filename, subfolder, type }) }
              })
            )
            yield* Ref.update(made, (all) =>
              Array.reduce(now, all, (map, { file, signature }) => HashMap.set(map, signature, { file, stopped }))
            )
            const saves = Array.getSomes(
              Array.map(now, ({ file, id }) => Option.map(file, (each) => ({ id, file: each })))
            )
            return FakeComfy.Outcome.cases.Succeed.make({
              ...plays,
              cached: kept,
              outputs: {
                ...Record.fromEntries(Array.map(saves, ({ file, id }) => [id, { images: [file] }] as const)),
                ...answersIn(workflow)
              },
              files: Array.map(saves, ({ file }) => ({ file, bytes: picture }))
            })
          })
      })
      return Layer.effectDiscard(Effect.orDie(saveAll(saved))).pipe(
        Layer.provide(ComfyClient.layer({ baseUrl })),
        Layer.provideMerge(fake)
      )
    })
  )
