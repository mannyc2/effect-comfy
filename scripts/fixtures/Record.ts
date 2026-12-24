/**
 * Records one ComfyUI into `packages/effect-comfy/test/fixtures/comfyui/<version>/`
 * (the layout `Recording.ts` describes), from a server nothing has touched:
 * `GET /object_info` comes first, before an upload adds a choice to
 * `LoadImage`.
 */
import { Array, Effect, FileSystem, Option, Order, Path, Record as Rec, Result, Schema, Stream } from "effect"
import { Zip } from "effect/encoding"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  Body,
  type Conversion,
  type Exchange,
  type Manifest,
  root
} from "../../packages/effect-comfy/test/recorded/Recording.ts"
import { DevTools } from "./DevTools.ts"
import { Editor } from "./Editor.ts"
import { exchanges, recordScenarios, savedImage, successPrompt } from "./Scenarios.ts"
import { normalization, normalizeStats, Session, SessionError } from "./Session.ts"
import { Stack } from "./Stack.ts"

const Json = Schema.fromJsonString(Schema.Unknown)
const decodeJson = Schema.decodeEffect(Json)
const encodePretty = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }))
const encodeCompact = Schema.encodeEffect(Json)

const Stats = Schema.Struct({
  system: Schema.Struct({
    comfyui_version: Schema.String,
    comfy_package_versions: Schema.Array(Schema.Struct({ name: Schema.String, installed: Schema.String }))
  })
})
const decodeStats = Schema.decodeUnknownEffect(Stats)

// The gallery's index: categories, each with its templates.
const GalleryIndex = Schema.Array(Schema.Struct({ templates: Schema.Array(Schema.Struct({ name: Schema.String })) }))
const decodeGalleryIndex = Schema.decodeEffect(Schema.fromJsonString(GalleryIndex))

const jsonOf = (step: string, exchange: Exchange) =>
  exchange.response.status === 200 && Body.guards.Json(exchange.response.body)
    ? Effect.succeed(exchange.response.body.value)
    : Effect.fail(new SessionError({ step, message: `answered ${exchange.response.status}` }))

const textOf = (step: string, made: { readonly exchange: Exchange; readonly bytes: Uint8Array }) =>
  made.exchange.response.status === 200
    ? Effect.succeed(new TextDecoder().decode(made.bytes))
    : Effect.fail(new SessionError({ step, message: `answered ${made.exchange.response.status}` }))

/**
 * What a `LOAD_3D` input holds in the editor's conversion. The editor fills
 * one from its live 3D viewer when it queues (a capture of the scene, the
 * camera), so its value depends on how far the viewer got.
 */
export const viewerValue = "<filled by the editor's 3D viewer when it queues>"

const Slots = Schema.Record(Schema.String, Schema.Unknown)
const ClassInputs = Schema.Record(
  Schema.String,
  Schema.Struct({ input: Schema.Struct({ required: Schema.optional(Slots), optional: Schema.optional(Slots) }) })
)
const decodeClassInputs = Schema.decodeEffect(Schema.fromJsonString(ClassInputs))
const ApiNode = Schema.Struct({ class_type: Schema.String, inputs: Schema.Record(Schema.String, Schema.Unknown) })
const decodeApiNode = Schema.decodeUnknownOption(ApiNode)

// An input slot the editor's 3D viewer fills: `["LOAD_3D", options?]`.
const isViewerSlot = Schema.is(Schema.TupleWithRest(Schema.Tuple([Schema.Literal("LOAD_3D")]), [Schema.Unknown]))

// The inputs of each class that the editor's 3D viewer fills, by class.
const viewerInputs = (objectInfo: typeof ClassInputs.Type): Readonly<Record<string, ReadonlyArray<string>>> =>
  Rec.map(objectInfo, (definition) =>
    Array.filterMap(Rec.toEntries({ ...definition.input.required, ...definition.input.optional }), ([name, slot]) =>
      isViewerSlot(slot) ? Result.succeed(name) : Result.failVoid
    )
  )

const fixViewerInputs = (conversion: Conversion, viewer: Readonly<Record<string, ReadonlyArray<string>>>): Conversion =>
  "error" in conversion
    ? conversion
    : {
        output: Rec.map(conversion.output, (raw) =>
          Option.match(decodeApiNode(raw), {
            onNone: () => raw,
            onSome: (node) => {
              const filled = viewer[node.class_type] ?? []
              return Array.isReadonlyArrayEmpty(filled)
                ? raw
                : {
                    ...node,
                    inputs: Rec.map(node.inputs, (value, name) => (Array.contains(filled, name) ? viewerValue : value))
                  }
            }
          })
        )
      }

/** Records everything, and returns the folder it wrote. */
export const record = Effect.fn("record")(function* (options: { readonly concurrency: number }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const session = yield* Session
  const editor = yield* Editor
  const devtools = yield* DevTools
  const stack = yield* Stack

  // What ComfyUI says its API is.
  const spec = yield* encodeCompact(yield* decodeJson(yield* stack.spec))

  // The server as it starts.
  const stats = yield* Effect.flatMap(
    session.exchange("system stats", { method: "GET", url: "/system_stats" }),
    (made) => jsonOf("system stats", made.exchange)
  )
  const { system } = yield* decodeStats(stats)
  const objectInfo = yield* Effect.flatMap(
    session.exchange("object info", { method: "GET", url: "/object_info" }),
    (made) => textOf("object info", made)
  )
  const viewer = viewerInputs(yield* decodeClassInputs(objectInfo))

  // The template gallery, and the editor's conversion of each template.
  const indexText = yield* Effect.flatMap(
    session.exchange("template index", { method: "GET", url: "/templates/index.json" }),
    (made) => textOf("template index", made)
  )
  const index = yield* decodeGalleryIndex(indexText)
  const names = Array.sort(
    Array.dedupe(Array.flatMap(index, (category) => Array.map(category.templates, (template) => template.name))),
    Order.String
  )
  yield* Effect.logInfo(`Converting ${names.length} templates in the editor`)
  const templates = yield* Effect.forEach(
    names,
    (name) =>
      Effect.gen(function* () {
        const text = yield* Effect.flatMap(
          session.exchange(`template ${name}`, { method: "GET", url: `/templates/${name}.json` }),
          (made) => textOf(`template ${name}`, made)
        )
        const workflow = yield* decodeJson(text)
        const conversion = fixViewerInputs(yield* editor.toApi(workflow), viewer)
        return { name, text, conversion }
      }),
    { concurrency: options.concurrency }
  )

  // The success prompt as the editor would save it, sent along as the editor does.
  const workflow = yield* editor.fromApi(successPrompt)
  const transcripts = yield* recordScenarios(workflow)

  const saved = yield* session.exchange("a saved image", {
    method: "GET",
    url: `/view?filename=${savedImage}&type=output&subfolder=`
  })
  const savedExchange: Exchange = {
    ...saved.exchange,
    response: {
      ...saved.exchange.response,
      body: Body.cases.Bytes.make({ size: saved.bytes.length, file: savedImage })
    }
  }
  const rest = yield* Effect.forEach(exchanges(workflow, saved.bytes), ([name, request]) =>
    Effect.map(session.exchange(name, request), (made) => made.exchange)
  )

  // Written from scratch, so a file that is no longer recorded goes.
  const dir = path.join(yield* path.fromFileUrl(root), system.comfyui_version)
  yield* fs.remove(dir, { recursive: true, force: true })
  yield* fs.makeDirectory(path.join(dir, "transcripts"), { recursive: true })
  yield* fs.makeDirectory(path.join(dir, "images"), { recursive: true })
  const writeJson = (file: string, value: unknown) =>
    Effect.flatMap(encodePretty(value), (text) => fs.writeFileString(path.join(dir, file), `${text}\n`))

  const manifest: Manifest = {
    comfyui: system.comfyui_version,
    packages: Rec.fromEntries(Array.map(system.comfy_package_versions, (p) => [p.name, p.installed] as const)),
    browser: devtools.browser,
    templates: templates.length,
    scenarios: Array.map(transcripts, (transcript) => transcript.scenario),
    normalized: normalization({ editor: true })
  }
  yield* writeJson("manifest.json", manifest)
  yield* writeJson("system_stats.json", normalizeStats(stats))
  yield* writeJson("http.json", [savedExchange, ...rest])
  yield* Effect.forEach(transcripts, (transcript) => writeJson(`transcripts/${transcript.scenario}.json`, transcript), {
    discard: true
  })
  yield* fs.writeFile(path.join(dir, "images", savedImage), saved.bytes)

  const entries = yield* Effect.forEach(templates, (template) =>
    Effect.map(encodeCompact(template.conversion), (conversion) => [
      Zip.file(`templates/${template.name}.json`, template.text),
      Zip.file(`editor/${template.name}.json`, conversion)
    ])
  )
  yield* Stream.fromIterable([
    Zip.file("object_info.json", objectInfo),
    Zip.file("openapi.json", spec),
    Zip.file("templates/index.json", indexText),
    ...Array.flatten(entries)
  ]).pipe(Stream.pipeThroughChannel(Zip.encode()), Stream.run(fs.sink(path.join(dir, "recording.zip"))))

  // Formatted as the repo formats JSON, so `bun run lint` passes on it.
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  yield* spawner.exitCode(
    ChildProcess.make("bun", ["x", "oxfmt", dir], { stdout: "inherit", stderr: "inherit", forceKillAfter: "5 seconds" })
  )

  const failed = Array.countBy(templates, (template) => "error" in template.conversion)
  yield* Effect.logInfo(
    `Recorded ComfyUI ${system.comfyui_version} into ${dir}: ${templates.length} templates (${failed} the editor could not convert), ${transcripts.length} scenarios, ${rest.length + 1} exchanges`
  )
  return dir
})
