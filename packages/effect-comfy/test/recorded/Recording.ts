/**
 * What `bun run fixtures:update` records from a real ComfyUI, and how the
 * tests read it back.
 *
 * A recording is a folder under `test/fixtures/comfyui/<version>/`, made
 * from a clean ComfyUI of that version (`scripts/comfyui/Dockerfile`) and
 * the editor it serves, open in headless Chrome. Nothing in it comes from
 * anyone's own server:
 *
 * - `manifest.json`: the versions it was recorded from, and what was
 *   normalized so that recording twice writes the same files.
 * - `system_stats.json`: `GET /system_stats`.
 * - `recording.zip`: `object_info.json` (`GET /object_info`), ComfyUI's
 *   OpenAPI document (`openapi.json`, from `openapi.yaml` in its source), the
 *   template gallery as served (`templates/index.json`, `templates/<name>.json`), and
 *   the editor's own conversion of each template to the API format
 *   (`editor/<name>.json`, the `output` of the editor's `graphToPrompt`).
 * - `http.json`: requests and ComfyUI's answers, one exchange each.
 * - `transcripts/<scenario>.json`: the prompts one scenario queued, the
 *   WebSocket messages its client received, and the requests it made.
 * - `images/`: what `/view` served for images the scenarios saved.
 *
 * `docs/fixtures.md` explains how to record a new version.
 */
import {
  Array,
  Context,
  Effect,
  Fiber,
  FileSystem,
  HashMap,
  Latch,
  Layer,
  Option,
  Order,
  Path,
  Predicate,
  Record,
  Result,
  Schema,
  SemVer,
  Stream,
  String
} from "effect"
import { Zip } from "effect/encoding"
import { EditorWorkflow } from "../../src/workflow/index.ts"

/** The versions a recording was made from. */
export const Manifest = Schema.Struct({
  comfyui: Schema.String,
  /** The Python packages ComfyUI pins, by name (`comfyui-frontend-package`). */
  packages: Schema.Record(Schema.String, Schema.String),
  /** The browser the editor ran in. */
  browser: Schema.String,
  templates: Schema.Int,
  scenarios: Schema.Array(Schema.String),
  /** What the recorder changed so that recording twice writes the same files. */
  normalized: Schema.Array(Schema.String)
})
export type Manifest = typeof Manifest.Type

/** The versions and flags an assets recording was made from (`--assets`). */
export const AssetsManifest = Schema.Struct({
  comfyui: Schema.String,
  /** The extra ComfyUI flags passed to enable the Assets API. */
  flags: Schema.Array(Schema.String),
  /** The Python packages ComfyUI pins, by name (`comfyui-frontend-package`). */
  packages: Schema.Record(Schema.String, Schema.String),
  scenarios: Schema.Array(Schema.String),
  /** What the recorder changed so that recording twice writes the same files. */
  normalized: Schema.Array(Schema.String)
})
export type AssetsManifest = typeof AssetsManifest.Type

/**
 * A WebSocket message: a text message as ComfyUI sent it, or what a binary
 * one held (`event` is its first 32 bits; a preview with metadata, event 4,
 * also has the metadata).
 */
export const Frame = Schema.Union([
  Schema.Struct({ type: Schema.String, data: Schema.Unknown }),
  Schema.Struct({
    binary: Schema.Struct({ event: Schema.Int, bytes: Schema.Int, metadata: Schema.optional(Schema.Unknown) })
  })
])
export type Frame = typeof Frame.Type

/** How an answer's body was kept: parsed JSON, text, or only its size. */
export const Body = Schema.TaggedUnion({
  Json: { value: Schema.Unknown },
  Text: { value: Schema.String },
  Bytes: { size: Schema.Int, file: Schema.optional(Schema.String) },
  Empty: {}
})
export type Body = typeof Body.Type

/** One request and ComfyUI's answer. */
export const Exchange = Schema.Struct({
  name: Schema.String,
  request: Schema.Struct({
    method: Schema.Literals(["GET", "HEAD", "POST", "PUT", "DELETE"]),
    /** The path and query, as sent (`/userdata/workflows%2Fa.json?overwrite=false`). */
    url: Schema.String,
    body: Schema.optional(Body)
  }),
  response: Schema.Struct({
    status: Schema.Int,
    contentType: Schema.optional(Schema.String),
    body: Body
  })
})
export type Exchange = typeof Exchange.Type

/** One scenario: what it queued, what its socket received, and what it asked. */
export const Transcript = Schema.Struct({
  scenario: Schema.String,
  description: Schema.String,
  clientId: Schema.String,
  /** Each prompt it queued, by prompt id: the API workflow it sent. */
  prompts: Schema.Record(Schema.String, Schema.Unknown),
  frames: Schema.Array(Frame),
  exchanges: Schema.Array(Exchange)
})
export type Transcript = typeof Transcript.Type

/** The editor's conversion of one template: what `graphToPrompt` output, or why it threw. */
export const Conversion = Schema.Union([
  Schema.Struct({ output: Schema.Record(Schema.String, Schema.Unknown) }),
  Schema.Struct({ error: Schema.String })
])
export type Conversion = typeof Conversion.Type

/** One template of the gallery, as served, and the editor's conversion of it. */
export interface Template {
  readonly name: string
  readonly workflow: unknown
  readonly editor: Conversion
}

/**
 * The ComfyUI versions recorded, oldest first. Tests run once per version;
 * one checks that this lists every default folder under `root`.
 */
export const recorded: ReadonlyArray<string> = ["0.46.0", "0.46.4", "0.48.0"]

/**
 * The ComfyUI versions recorded with `--enable-assets --enable-asset-hashing`,
 * oldest first (`<version>-assets`).
 */
export const recordedAssets: ReadonlyArray<string> = ["0.48.0-assets"]

/**
 * Whether the recording of `version` asked for jobs (`/api/jobs`), image
 * channels and masks: 0.46.0 was last recorded before the recorder did.
 */
export const hasJobs = (version: string) => version !== "0.46.0"

/**
 * Whether the editor of `version` reads widgets saved both ways by name
 * (`EditorWorkflow.NamedValuesRestore`): those of 0.46 read them by position.
 */
export const restoresByName = (version: string) => !String.startsWith(version, "0.46.")

/** The choices of `ColorTransfer`'s `method`, which the recorder sends a wrong one: 0.48 added one. */
export const colorTransferMethods = (version: string): ReadonlyArray<string> => [
  "reinhard_lab",
  "mkl_lab",
  "histogram",
  ...(String.startsWith(version, "0.46.") ? [] : ["wavelet"])
]

/** The folder every recording is in, one subfolder per ComfyUI version. */
export const root = new URL("../fixtures/comfyui/", import.meta.url)

const ASSETS_SUFFIX = "-assets"

/** Every folder under `root`, sorted. */
export const folders = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return Array.sort(yield* fs.readDirectory(yield* path.fromFileUrl(root)), Order.String)
})

/** The default ComfyUI versions recorded, oldest first. */
export const versions = Effect.map(folders, (entries) =>
  Array.map(
    Array.sort(
      Array.filterMap(
        Array.filter(entries, (entry) => !String.endsWith(entry, ASSETS_SUFFIX)),
        (entry) => SemVer.parse(entry)
      ),
      SemVer.Order
    ),
    (version) => SemVer.format(version)
  )
)

/** The assets-enabled ComfyUI recordings (`<version>-assets`), oldest first. */
export const assetVersions = Effect.map(folders, (entries) =>
  Array.map(
    Array.sort(
      Array.filterMap(
        Array.filter(entries, (entry) => String.endsWith(entry, ASSETS_SUFFIX)),
        (entry) => SemVer.parse(String.slice(entry, 0, -ASSETS_SUFFIX.length))
      ),
      SemVer.Order
    ),
    (version) => `${SemVer.format(version)}${ASSETS_SUFFIX}`
  )
)

export class RecordingError extends Schema.TaggedError<RecordingError, { readonly brand: unique symbol }>()(
  "RecordingError",
  {
    version: Schema.String,
    file: Schema.String,
    message: Schema.String
  }
) {}

/**
 * One recording, read from its folder. The archive is read once, when a test
 * first asks for something in it, and kept.
 */
export class Recording extends Context.Service<
  Recording,
  {
    readonly version: string
    readonly manifest: Manifest
    readonly systemStats: unknown
    readonly http: ReadonlyArray<Exchange>
    readonly transcript: (scenario: string) => Effect.Effect<Transcript, RecordingError>
    /** The bytes of a file under `images/`. */
    readonly image: (file: string) => Effect.Effect<Uint8Array, RecordingError>
    readonly objectInfo: Effect.Effect<unknown, RecordingError>
    /** ComfyUI's OpenAPI document, `openapi.yaml` in its source, as JSON. */
    readonly spec: Effect.Effect<unknown, RecordingError>
    /** `GET /templates/index.json`. */
    readonly galleryIndex: Effect.Effect<unknown, RecordingError>
    /** The gallery, by name. */
    readonly templates: Effect.Effect<ReadonlyArray<Template>, RecordingError>
  }
>()("effect-comfy/test/recorded/Recording") {}

const decodeJson = <A>(schema: Schema.Decoder<A>, text: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(text)

/** Reads the entries of a zip file, as text, by path. */
export const readArchive = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.stream(file).pipe(
    Stream.pipeThroughChannel(Zip.decode()),
    Stream.mapEffect((entry) =>
      Effect.map(Stream.mkString(Stream.decodeText(entry.body)), (text) => [entry.header.path, text] as const)
    ),
    Stream.runFold(
      () => HashMap.empty<string, string>(),
      (all, [path, text]) => HashMap.set(all, path, text)
    )
  )
})

/** The recording of ComfyUI `version`. */
export const layer = (version: string): Layer.Layer<Recording, RecordingError, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    Recording,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = path.join(yield* Effect.orDie(path.fromFileUrl(root)), version)
      // Fails with a `RecordingError` naming the file that could not be read.
      const reading = (file: string) =>
        Effect.mapError(
          (error: { readonly message: string }) => new RecordingError({ version, file, message: error.message })
        )
      const readJson = <A>(file: string, schema: Schema.Decoder<A>) =>
        fs.readFileString(path.join(dir, file)).pipe(
          Effect.flatMap((text) => decodeJson(schema, text)),
          reading(file)
        )

      const manifest = yield* readJson("manifest.json", Manifest)
      const systemStats = yield* readJson("system_stats.json", Schema.Unknown)
      const http = yield* readJson("http.json", Schema.Array(Exchange))

      // Forked once into the layer's scope, so a test that is interrupted while
      // it waits does not stop the read for the next one. It starts when a test
      // first asks: a suite that reads only `http` never unzips the archive.
      const asked = yield* Latch.make(false)
      const reader = yield* Effect.forkScoped(
        asked.await.pipe(
          Effect.andThen(readArchive(path.join(dir, "recording.zip"))),
          Effect.provideService(FileSystem.FileSystem, fs),
          reading("recording.zip")
        )
      )
      const archive = Effect.andThen(asked.open, Fiber.join(reader))
      const entry = <A>(file: string, schema: Schema.Decoder<A>) =>
        Effect.flatMap(archive, (all) =>
          Option.match(HashMap.get(all, file), {
            onNone: () => Effect.fail(new RecordingError({ version, file, message: "not in recording.zip" })),
            onSome: (text) => decodeJson(schema, text).pipe(reading(file))
          })
        )

      const templates = Effect.flatMap(archive, (all) =>
        Effect.forEach(
          Array.sort(
            Array.filterMap(Array.fromIterable(HashMap.keys(all)), (key: string) => {
              const name = /^templates\/(.+)\.json$/.exec(key)?.[1]
              return name === undefined || name === "index" ? Result.failVoid : Result.succeed(name)
            }),
            Order.String
          ),
          (name) =>
            Effect.all({
              name: Effect.succeed(name),
              workflow: entry(`templates/${name}.json`, Schema.Unknown),
              editor: entry(`editor/${name}.json`, Conversion)
            })
        )
      )

      return Recording.of({
        version,
        manifest,
        systemStats,
        http,
        transcript: (scenario) => readJson(`transcripts/${scenario}.json`, Transcript),
        image: (file) => fs.readFile(path.join(dir, "images", file)).pipe(reading(`images/${file}`)),
        objectInfo: entry("object_info.json", Schema.Unknown),
        spec: entry("openapi.json", Schema.Unknown),
        galleryIndex: entry("templates/index.json", Schema.Unknown),
        templates
      })
    })
  ).pipe(Layer.merge(Layer.succeed(EditorWorkflow.NamedValuesRestore, restoresByName(version))))

/** One assets-enabled recording (`<version>-assets`), read from its folder. */
export class AssetsRecording extends Context.Service<
  AssetsRecording,
  {
    readonly version: string
    readonly manifest: AssetsManifest
    readonly systemStats: unknown
    readonly http: ReadonlyArray<Exchange>
    readonly transcript: (scenario: string) => Effect.Effect<Transcript, RecordingError>
    /** The bytes of a file under `images/`. */
    readonly image: (file: string) => Effect.Effect<Uint8Array, RecordingError>
  }
>()("effect-comfy/test/recorded/AssetsRecording") {}

/** The assets-enabled recording at folder `name` (such as `"0.48.0-assets"`). */
export const assetsLayer = (
  name: string
): Layer.Layer<AssetsRecording, RecordingError, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    AssetsRecording,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = path.join(yield* Effect.orDie(path.fromFileUrl(root)), name)
      const reading = (file: string) =>
        Effect.mapError(
          (error: { readonly message: string }) => new RecordingError({ version: name, file, message: error.message })
        )
      const readJson = <A>(file: string, schema: Schema.Decoder<A>) =>
        fs.readFileString(path.join(dir, file)).pipe(
          Effect.flatMap((text) => decodeJson(schema, text)),
          reading(file)
        )

      const manifest = yield* readJson("manifest.json", AssetsManifest)
      const systemStats = yield* readJson("system_stats.json", Schema.Unknown)
      const http = yield* readJson("http.json", Schema.Array(Exchange))

      return AssetsRecording.of({
        version: name,
        manifest,
        systemStats,
        http,
        transcript: (scenario) => readJson(`transcripts/${scenario}.json`, Transcript),
        image: (file) => fs.readFile(path.join(dir, "images", file)).pipe(reading(`images/${file}`))
      })
    })
  )

/** A text message's type, or `binary:<event>`. */
export const frameType = (frame: Frame): string => ("binary" in frame ? `binary:${frame.binary.event}` : frame.type)

/**
 * Which messages a transcript has, as `type(key, ...)` with the keys of each
 * message's `data`, once each, sorted: what two recordings of a scenario
 * agree on even when timing changes how many progress messages came, and in
 * what order.
 */
export const signature = (frames: ReadonlyArray<Frame>): ReadonlyArray<string> =>
  Array.sort(
    Array.dedupe(Array.map(frames, (frame) => `${frameType(frame)}(${Array.join(dataKeys(frame), ", ")})`)),
    Order.String
  )

/** The keys of a text message's `data`, sorted, to compare shapes across servers. */
export const dataKeys = (frame: Frame): ReadonlyArray<string> =>
  "binary" in frame || !Predicate.isObject(frame.data) ? [] : Array.sort(Record.keys(frame.data), Order.String)
