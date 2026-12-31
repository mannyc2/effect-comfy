# effect-comfy

A [ComfyUI](https://github.com/comfyanonymous/ComfyUI) client built on [Effect](https://effect.website).

> Early days: the API may change.

## Install

```sh
npm install effect-comfy effect @effect/platform-node
npm pkg set type=module
# or: bun add effect-comfy effect @effect/platform-node
```

`effect` (4.2.0 or newer in the 4.x line) is a peer dependency. `@effect/platform-node` gives a
program in Node or Bun its files and its WebSocket; one for the browser does not need it.
`npm pkg set type=module` says that your files use `import`: `npm init` writes the opposite, `commonjs`,
and Node then refuses them.

## Usage

Export a workflow from ComfyUI (_File > Export_) as `workflow.json`, put this beside it as `main.ts`, and run
`node main.ts` (or `bun main.ts`). It runs the workflow and saves the images it makes:

```ts
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Console, Effect, FileSystem, Layer, Path, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Workflow } from "effect-comfy/workflow"

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const workflow = yield* Workflow.fromBytes(yield* fs.readFile("workflow.json"))
  const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow })
  const events = comfy("RunTemplate", { source }).pipe(Stream.tap((event) => Console.log(event._tag)))
  const outputs = yield* ComfySchema.outputsOf(events)
  for (const image of ComfySchema.imagesOf(outputs)) {
    // ComfyUI names the file and its folder. Joined to "/" first, a ".." in either stays in this folder.
    const file = path.join(".", path.join("/", image.subfolder, image.filename))
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFile(file, yield* comfy("GetImage", image))
  }
})

const Comfy = ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:8188") }).pipe(
  Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
)

program.pipe(Effect.provide([Comfy, NodeServices.layer]), NodeRuntime.runMain)
```

`ComfyClient` is one function for every ComfyUI operation in `ComfyRpcs`: `comfy("GetSystemStats")`,
`comfy("GetQueue")` and so on. The later examples here leave out the imports and the layers.

**ComfyUI writes two formats.** _File > Export_ gives the editor's, which _Save_ keeps too, and
_File > Export (API)_ the one ComfyUI runs.
`Workflow.fromBytes` (from `effect-comfy/workflow`) reads a file of either, or a PNG that ComfyUI saved.
`RunTemplate` takes both, and can set inputs by name. `Run` and `QueuePrompt` take the API format
alone, and send it as it is. A call that is given something other than the workflow it takes fails with a
`PromptValidationError` that says what to do, before anything is sent to ComfyUI.

`Run` and `RunTemplate` stream a run's events and end when the prompt does. Stopping the stream early,
by interrupting it or taking fewer events, takes the prompt it queued off ComfyUI's queue or interrupts
it; a prompt it found under the caller's `promptId` is left alone. `WatchPrompt` follows a prompt
without owning it.

`ComfySchema.randomPromptId` makes a prompt id to pass to `Run` or `QueuePrompt` before queueing.

A video is too large to hold whole. `GetImageStream` gives a file as it arrives, in chunks of at
most 64 KiB, through a host or pool too; stopping the stream closes the request to ComfyUI.
`UploadStream.direct` uploads a stream straight to ComfyUI over a `ComfyConnection`, holding a
chunk at a time (in Node, Bun or Deno; a browser cannot stream a request to ComfyUI). Effect RPC
sends a call as one message, so an upload through a host or pool is held whole:
`UploadStream.buffered` collects a stream up to the `maxBytes` you give and sends it with
`UploadImage`.

```ts
const saveVideo = (video: ComfySchema.ImageRef) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const fs = yield* FileSystem.FileSystem
    yield* comfy("GetImageStream", video).pipe(Stream.run(fs.sink("clip.mp4")))
  })

const uploadVideo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  return yield* UploadStream.direct({ image: fs.stream("clip.mp4"), filename: "clip.mp4" })
})
```

`ImageInfo` reads an image's format, width and height from its header, without decoding it: PNG,
JPEG, WebP and GIF. The size is the one ComfyUI's `LoadImage` gives, turned upright as the
image's EXIF orientation says. `ImageInfo.fromStream` reads a stream only as far as the header and
then stops it, which closes a download's request:

```ts
const sizeOf = (image: ComfySchema.ImageRef) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    // { format: "png", width: 1024, height: 768, orientation: 1 }
    return yield* ImageInfo.fromStream(comfy("GetImageStream", image))
  })
```

`ListModels` lists the files of a model folder, and `GetModelMetadata` reads what a `.safetensors`
file says of itself in its header (its base model, training tags, trigger words). When ComfyUI has
none to give, it fails with `ModelMetadataNotFound`, whose `missing` says what is not there: the
folder, the file, or its metadata.

`GetFeatures` reads the server's feature flags (its upload limit, whether it sends preview
metadata), every flag a custom node adds included. `GetNodeReplacements` lists, for each node class
ComfyUI has replaced, the class it loads in its place and how the old node's widgets, inputs and
outputs map onto it; a ComfyUI too old to have the list gives `{}`. `SubscribeLogs` follows the
server's console log as ComfyUI writes it, from the lines it still holds when `backlog` is true, and
unsubscribes when the stream ends:

```ts
comfy("SubscribeLogs", { backlog: true }).pipe(Stream.runForEach((entry) => Console.log(entry.time, entry.text)))
```

`Events` streams what ComfyUI sends over its WebSocket. Every message ComfyUI 0.50.0 sends has a typed
case of `ServerEvent`: a prompt's progress, the text a node shows while it runs (`ProgressText`), the
server's feature flags, its scan and export of assets, its agent's state, and its chat nodes'
messages. The messages custom nodes send of their own (`PromptServer.instance.send_sync`) come as
`Other`, with the type and the data as they came. Read the data with a `Schema`:

```ts
const Monitor = Schema.Struct({ cpu_utilization: Schema.Finite })

const cpu = comfy("Events", {}).pipe(
  Stream.filter((event) => ComfyEvents.ServerEvent.guards.Other(event)),
  Stream.filter((event) => event.type === "crystools.monitor"),
  Stream.mapEffect((event) => Schema.decodeUnknownEffect(Monitor)(event.data))
)
```

`PromptState.fold` turns a run's events into snapshots for a progress display. A snapshot is `Queued`,
`Running`, `Succeeded`, `Failed` or `Interrupted`, and has only what is true of it: a `Queued` one its
`queueNumber`, a `Failed` one its `failure`, and a `Running` one the `activeNode`, its `timing` and the
latest `progress` with that node's `stepsPerSecond`. Given the
workflow, a snapshot also names the running node's class and title and has `overallProgress`, from 0
to 1, in which a node counts once, or by its steps once it reports them, and cached nodes count as
done. Nodes that run at the same time each count their steps. A node in a loop counts once, when the
whole loop has ended, since ComfyUI does not say how many turns it will take.
`nodeMs` holds how long each node ran, by its id in the workflow, to see where a run's time goes or
compare two versions of a workflow. A node in a loop has the time of all its turns, and the node that
starts the loop the time of the whole loop. Nodes that ran at the same time, as API nodes do, each
have their whole time, so the times can add up to more than the run's `elapsedMs`. What ran while the
WebSocket was down is not fully known: a node that ended then counts until the first event after, one
that started then counts from that event, and one that did both is not in `nodeMs`.

```ts
const show = PromptState.match({
  Queued: ({ queueNumber }) => Console.log(`number ${queueNumber} in the queue`),
  Running: ({ activeNode, overallProgress }) => Console.log(activeNode?.title, overallProgress),
  Succeeded: ({ outputs }) => Console.log(ComfySchema.imagesOf(outputs)),
  Failed: ({ failure }) => Console.log(failure.message),
  Interrupted: () => Console.log("interrupted")
})
const progress = comfy("Run", { workflow }).pipe(
  PromptState.fold({ workflow }),
  Stream.runForEach((state) => show(state))
)
```

Nothing comes before the first event, so a prompt ComfyUI does not have gives `PromptNotFound` and no
snapshot. Code without Effect folds one event at a time: `PromptState.folder` starts, and
`PromptState.step` takes each event with the time it arrived.

Every procedure runs in a span named after it, which carries ids, counts and sizes as `comfy.*`
attributes but never a workflow's values, a prompt's text or the name of a file. `ComfyTrace.run`
adds spans for one run: `comfy.run`, `comfy.queue_wait` and one each time a node runs, with its
steps, duration and step rate. The spans of nodes that run at the same time overlap, and a node in a
loop has one for each turn. Provide a `Tracer`, such as an Otlp layer from `effect/observability`, to
export them:

```ts
const traced = comfy("Run", { workflow }).pipe(ComfyTrace.run({ workflow }))
```

`RunRecorder.record` (from `effect-comfy/records`) writes how a run went to a file as it goes, in the
folder where `comfy run` keeps its own: settings and model names, timings, what was cached, and how it
ended. Prompts and any other text that may not be a setting are hidden
([what is shown](https://github.com/mannyc2/effect-comfy/blob/main/docs/run-records.md)). Nothing is
recorded without it, and a record that cannot be written changes nothing about the run. If you choose the
prompt's id yourself, or follow a prompt with `WatchPrompt`, give `record` the `promptId` too, so that a run
which gets no answer can say that ComfyUI may have it already. Give it the `outputs` when you ask for only
some of them, and the `url` when you use more than one ComfyUI.

`RunRecords` reads the records, `RunDiff.compare` compares two, and `RunTimeline.trace` makes one into a
timeline that [Perfetto](https://ui.perfetto.dev) opens, as `comfy trace` does. `RunHistory` tells from all
your runs why one failed or took long and what would help, and `RunWords` says it in English
([how to use it](https://github.com/mannyc2/effect-comfy/blob/main/docs/run-records.md#what-the-other-runs-tell)):

```ts
import { RunHistory, RunRecord, RunRecorder, RunRecords, RunWords } from "effect-comfy/records"

const recorded = comfy("Run", { workflow }).pipe(RunRecorder.record({ workflow, comfy }))

const stepsPerSecond = Effect.gen(function* () {
  const records = yield* RunRecords.RunRecords
  const last = yield* records.find("last")
  return Record.map(last.nodes, (node) => RunRecord.stepsPerSecond(node))
}).pipe(Effect.provide(RunRecords.layer))

const whatWentWrong = Effect.gen(function* () {
  const records = yield* RunRecords.RunRecords
  const recent = yield* records.recent(500)
  // A record that this version can't read is a failure in the list.
  const history = RunHistory.make(Array.getSuccesses(Array.map(recent, ({ record }) => record)))
  // "2 runs ran out of memory. It happened in the sampler. 1536 × 1024 is most likely too large: 1152 × 768 worked."
  return Array.map(RunHistory.troubles(history), (same) => {
    const which = same.length === 1 ? "A run" : `${same.length} runs`
    return `${which} ${RunWords.what(same[0])}. ${RunWords.why(same[0])}`
  })
}).pipe(Effect.provide(RunRecords.layer))
```

With this repository's [add-on](https://github.com/mannyc2/effect-comfy/blob/main/comfyui/effect-comfy-bridge/README.md)
in ComfyUI, `RunNotes.layer` around a recorded run also records what went on inside: which models were loaded and what
had to go for them. `RunInside.spent` divides the run's time over that, and `RunWords.went` says it, such as "38 of 51
seconds went on loading a model that ComfyUI had just dropped from memory." A run with `RunProfile.asking` in its
`extraData` also records every operation that the GPU ran in two steps, and `RunProfile.means` says what limits a step.

Every procedure fails with `ComfyRequestError` when ComfyUI cannot be reached or answers badly.
Its `reason` says which (`ComfyUnreachable`, `ErrorStatus` or `InvalidAnswer`), and no message
names ComfyUI's address. Recover from one with `Effect.catchReason`:

```ts
comfy("GetSystemStats").pipe(
  Effect.catchReason("ComfyRequestError", "ComfyUnreachable", () => Effect.succeed(undefined))
)
```

A workflow ComfyUI refuses fails with `PromptValidationError`, whose `nodeErrors` hold each node's
issues as ComfyUI reported them (`type`, `message`, `details`, `extraInfo`), read without failing
on a custom node's odd entry. `ComfyError` reads the common cases from it: `formatValidationError`
writes a line per rejected input, `missingInputFiles` lists the files a loader node could not find
(upload them and run again), `missingNodeClasses` the node classes ComfyUI does not have, and
`invalidChoices` the inputs set to a value their list does not offer. `isOutOfMemory` tells a
`RunFailed` that ran out of GPU memory from other failures.

```ts
comfy("Run", { workflow }).pipe(
  Stream.tapErrorTag("PromptValidationError", (error) => Console.error(ComfyError.formatValidationError(error)))
)
```

`ComfyUploads` names an upload by the SHA-256 of its bytes and sends it once, so an app that edits
the same photo again and again, or an eval over a dataset, uploads each file one time. Its
`retryStale` runs an effect once more when ComfyUI refused it for a file `upload` sent that ComfyUI
no longer has (a restart, a cleaned input folder), so upload inside the effect:

```ts
const edit = Effect.gen(function* () {
  const uploads = yield* ComfyUploads.ComfyUploads
  const ref = yield* uploads.upload(photo)
  const workflow = { ...img2img, "1": { class_type: "LoadImage", inputs: { image: ComfySchema.filePath(ref) } } }
  return yield* ComfySchema.outputsOf(comfy("Run", { workflow }))
})

Effect.flatMap(ComfyUploads.ComfyUploads, (uploads) => uploads.retryStale(edit))
```

Provide `ComfyUploads.layer` over any client, a pool's included. Over a client built with
`ComfyClient.layerFromConnection`, with the `ComfyConnection` provided too, it also forgets its
uploads each time ComfyUI's socket connects again. It uploads with `UploadImage`, which every ComfyUI
has, rather than the Assets API.

A ComfyUI started with `--enable-assets` keeps a record of each file it has, an asset, with a name,
tags, a BLAKE3 hash and metadata of your own. `ListAssets` filters them by tag and name,
`UploadAsset` adds a file, `GetAssetContentStream` downloads one, and `UpdateAsset`, `AddAssetTags`,
`RemoveAssetTags` and `DeleteAsset` change the record and leave the file as it is.
`HasAssetHash` says whether ComfyUI has a file already, and `CreateAssetFromHash` makes an asset of it
without sending its bytes, when ComfyUI has `--enable-asset-hashing` too. Without those flags they fail
with `AssetsDisabled`. Both are off by default, but ComfyUI's Windows standalone build
(`--windows-standalone-build`) turns assets on. A workflow loads an asset by its file:

```ts
const useAsset = Effect.gen(function* () {
  const asset = yield* comfy("UploadAsset", { content: photo, filename: "cat.png", tags: ["input", "pets"] })
  const file = yield* Effect.fromOption(ComfySchema.assetFile(asset))
  return { class_type: "LoadImage", inputs: { image: ComfySchema.filePath(file) } }
})
```

`RunTemplate` runs a workflow someone already made, setting inputs by name. It takes a workflow
saved in ComfyUI, one from its template gallery, or one you send, in either of ComfyUI's formats:

```ts
comfy("RunTemplate", SavedWorkflow.make("portraits/fox.json", { "Positive.text": "a fox in the snow" }))

comfy("RunTemplate", {
  source: ComfySchema.TemplateSource.cases.Inline.make({ workflow }),
  params: { "Positive.text": "a fox in the snow" }
})
```

Drop an image it saved into ComfyUI and the workflow opens as you laid it out, with the values that
image was made with. As with an image made in ComfyUI, whoever has the file can read the workflow, its
notes and muted nodes included; `extraData: { extra_pnginfo: {} }` leaves it out, and the prompt stays.

TypeScript can check a saved workflow's inputs against your ComfyUI while you write them: see
[Types from your ComfyUI](#types-from-your-comfyui).

`ListWorkflows` and `ListTemplates` list what there is. The gallery has hundreds of templates, and
`SearchTemplates` finds those for a task, the best fit first:

```ts
comfy("SearchTemplates", { query: "remove background", localOnly: true, limit: 5 })
```

`localOnly` leaves out those that use ComfyUI's paid partner nodes. `DescribeTemplate` lists a workflow's
inputs and output nodes; `Template.outputNodes` finds one of those by its title in that answer, for
`ComfySchema.imagesOf` to read the images of. `GetWorkflow`, `SaveWorkflow`, `MoveWorkflow` and `DeleteWorkflow` manage saved workflows,
never replacing one unless asked to. `EditorWorkflow.toApi` (from `effect-comfy/workflow`)
converts the editor's format to the API format in your own code, given the classes' `NodeSpec`s,
and `EditorWorkflow.fromApi` converts back, laying the nodes out, so that a workflow written with
`Graph` or taken from a prompt can be opened in the editor or saved with `SaveWorkflow`.
`EditorWorkflow.withValues` writes the values of a prompt into the saved workflow it came from.

To write a new workflow in TypeScript, call the node classes that `comfy codegen` generates from
your server: all of them, or just those you name or your workflows use (`--classes`,
`--from-workflows`), asked for one at a time. Each call makes a node, whose outputs go into the next
call, by position or by name (`checkpoint.CLIP`), and `Graph.compile` makes the workflow. The
compiler checks every link and fixed choice; `Graph.validate` and `ComfyPreflight` (below) check the rest before the workflow is
queued. A build script can write the module itself with `NodeCodegen.fetchClasses` and
`NodeCodegen.sync`, and fail in CI with `NodeCodegen.check` when the server's classes changed.

```ts
import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts" // comfy codegen --out src/nodes.ts

const [model, clip, vae] = Nodes.CheckpointLoaderSimple({ ckpt_name: "v1-5-pruned-emaonly.safetensors" })
const positive = Nodes.CLIPTextEncode({ text: "a fox in the snow", clip })
const negative = Nodes.CLIPTextEncode({ text: "blurry", clip })
const latent = Nodes.EmptyLatentImage({ width: 768 })
const sampled = Nodes.KSampler({ model, positive, negative, latent_image: latent })

const { workflow, ids } = Graph.compile({
  saved: Nodes.SaveImage({ images: Nodes.VAEDecode({ samples: sampled, vae }) })
})

comfy("Run", { workflow })
```

The workflow has the nodes given to `Graph.compile` and every node they read from. **Give it each node
that saves or previews something:** no other node reads those, so one that is made and not given is left
out, and nothing says so. Making them right there, as above, is the surest way not to forget one. `ids`
has their ids under the same names, to find their images in a run's outputs. A workflow is then an
ordinary function with typed inputs and results. Declared with Effect's `Rpc.make`, with `ComfyRpcs.RunErrors` as its error, the
same function is an MCP tool through `RpcMcp` or a command through `RpcCli`
([example](https://github.com/mannyc2/effect-comfy/blob/main/examples/src/14-workflow-as-a-function.ts)).

`comfy models --out src/models.d.ts` writes the names of the server's model files, for your editor to
suggest where a loader takes one (`ckpt_name: "`), those of custom nodes too. Any other string still
compiles, and so does everything without the file. The names may be private, so the command has git ignore it.
TypeScript 7.1 can also ask the server itself, with no file to write: see
[Types from your ComfyUI](#types-from-your-comfyui).

To change a workflow that exists, such as one saved in the editor, use `Graph.build` with `onto`. It
adds nodes one at a time, and the workflow's own keep their ids. `Graph.findSingle` gives one of them with typed outputs, and
`graph.replaceUses` puts a node between an output and everything that reads it:

```ts
const withLora = Result.map(Graph.findSingle(saved, Nodes.CheckpointLoaderSimple), (loader) =>
  Graph.build(
    (graph) => {
      const lora = graph.add(Nodes.LoraLoaderModelOnly, { model: loader.MODEL, lora_name: "ink.safetensors" })
      graph.replaceUses(loader.MODEL, lora)
    },
    { onto: saved }
  )
)
```

`SuggestNodes` says what to link to a node's inputs and outputs, for a menu or an agent that adds nodes:

```ts
comfy("SuggestNodes", { nodeClass: "KSampler", output: "LATENT" }) // VAEDecode's samples, then others that take it
```

It offers only classes that the server has and that take the link. The likeliest come first: those that
ComfyUI's templates and the examples of popular custom nodes link there, by how many of them do (`seen`).
`localOnly` leaves out partner nodes here too. `NodeSuggestions` (from `effect-comfy/workflow`) does the same
over `NodeSpec`s in your own code, by the counts that its `defaultLinks` loads.

`Graph.toSchema(Nodes.KSampler)` is an Effect `Schema` of the values a class takes (its links left
out), with each input's bounds, choices and default, and `Graph.toSchema(Nodes.KSampler.inputs.steps)`
one input's: for a form, command line flags or an HTTP API whose decoded values a call of the class takes.

FLUX 3, MOSS-Image and Ideogram 4 can be told what goes where in a picture. ComfyUI has a layout node
for each, and all three take the same list, of `PromptElement`s:

```ts
import { PromptElement } from "effect-comfy/workflow"

const elements: ReadonlyArray<PromptElement.PromptElement> = [
  // Top, left, bottom and right, in thousandths of the picture.
  { type: "obj", bbox: [150, 100, 900, 450], desc: "a white lighthouse" },
  { type: "text", bbox: [50, 500, 200, 950], text: "OPEN DAY", desc: "hand-painted capitals" }
]
const text = Nodes.Flux3LayoutPrompt({ prompt: "a poster at dusk", element: elements })
```

`PromptElement.PromptElement` is also a `Schema`. It refuses a box that is upside down or off the picture, which
ComfyUI doesn't, and it tells a language model how to fill in the list (`LanguageModel.generateObject`).

`comfy to-ts workflow.json` goes the other way: it writes a workflow made in the editor (either
format, or a PNG ComfyUI saved) as such a module, one call per node, which makes the same workflow
(`GraphCodegen.generate` in your own code).

`ApiWorkflow` (from `effect-comfy/workflow`) reads and changes a workflow in the API format, one
built or one decoded with `ApiWorkflow.ApiWorkflow`, without changing the one it is given. `findNodes`
and `findSingle` find nodes by class, title or a function; `followLink` follows a link to the node
it reads from; `prune` keeps only some nodes and what they read from; `patch` sets inputs and
titles, writing a list as `Graph` does; and `diff` says what changed between two workflows,
pairing their nodes by what they are, so a renumbered workflow is unchanged. Those that can fail
give a `Result` (`Effect.fromResult` makes it an effect):

```ts
import { Result } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"

declare const workflow: ApiWorkflow.ApiWorkflow

// Fails with SingleNodeNotFound when the workflow has no sampler, or several.
const reseeded = Result.gen(function* () {
  const [id] = yield* ApiWorkflow.findSingle(workflow, { classType: "KSampler" })
  return yield* ApiWorkflow.patch(workflow, { [id]: { inputs: { seed: 5 } } })
})

Result.map(reseeded, (after) => ApiWorkflow.diff(workflow, after).changed) // the sampler, with its seed before and after
```

Any API workflow, built or exported from the editor, can be checked before it costs a prompt.
`Graph.validate(workflow, Nodes)` checks it against the generated classes with no server: classes,
required inputs, kinds, ranges, fixed choices, link types, loops and ComfyUI's dynamic inputs.
`ComfyPreflight.check` runs the same check against the server's own definitions, asking only for
the classes the workflow uses, and also finds the classes, model files and input images the server
lacks, each with the nearest it has; `checkAll` gives a report for each of several workflows. They
all report every problem at once:

```ts
import { ComfyPreflight } from "effect-comfy"

Graph.validate(workflow, Nodes) // [] when the classes take it

yield * ComfyPreflight.checkOrFail(workflow) // or fails with PreflightFailed, holding every problem
yield * comfy("QueuePrompt", { workflow })
```

`ComfyClient.layerRemote({ url, token })` (WebSocket) and `ComfyClient.layerRemoteHttp({ url, token })`
(HTTP) give the same client against a `ComfyHost` or a `MultiHost` (`comfy serve`), with the same error
types, so the code above does not change when ComfyUI moves behind a host. With several ComfyUIs behind it, a call
about one of them has to say which, with `PoolRouting.withBackend("gpu-0")` (from `effect-comfy/pool`), or fails with an
`ErrorStatus` 400: `GetSystemStats`, `ClearQueue`, `ClearHistory`, `FreeMemory`, `SubscribeLogs`, `Interrupt` with `any`
and, unless the host has a `userdataBackend`, those for saved workflows. A host that cannot be reached is
`ComfyUnreachable`, as is one that says nothing over the WebSocket for 30 seconds, or needs longer
to send one answer over a slow network, and a refused token an `ErrorStatus` 401 (over the WebSocket, when an
`HttpClient` is provided too: the host refuses the upgrade, which a WebSocket does not report, so
the client asks it over HTTP). A browser logs in at the host's
`sessionPath`, which sets an `HttpOnly`, `SameSite=Strict` session cookie for `/images` and
`/previews`; `/rpc` takes it only from a host built with `cookieAuth: true`. `ComfyHost.layerRequireLogin`
puts your app's own pages behind the same login. The host answers no CORS
preflight, so a page calls it from the host's own site (its own origin, or over the WebSocket another
origin that `allowedOrigins` lists); a page on another site needs a reverse proxy that puts both
under one site. `ComfyConnection` accepts custom `headers` for reverse proxies or cloud ComfyUI
endpoints. A `Run` whose connection to the host drops is treated as one whose ComfyUI stopped
answering: its prompt is left running when the caller has its id. Over HTTP the host cannot tell
that from the caller stopping the call, so stop such a prompt with `Interrupt`. The client also
drives the adapters:
`RpcCli.subcommands(ComfyRpcs.ComfyRpcs, { client: Effect.service(ComfyClient.ComfyClient), expose })` and
`RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client: Effect.service(ComfyClient.ComfyClient), expose })`.
`ComfyClient.layerFromConnection` runs the client over a `ComfyConnection` you provide, so it can
share one connection with a `ComfyHost` in the same process.

`rateLimit` limits how often a host is called, for example to
`{ limit: 2, window: "1 minute", procedures: ["Run", "RunTemplate", "QueuePrompt"] }`. Its `key` says who is
counted together; without one, everyone shares the limit. A call too many fails with status 429, for which
`ComfyError.isTransient` is true.

Update a host's clients along with it. The `Events` stream of a 0.0.4 client ends at the first event
0.0.4 does not know, which a newer host sends as soon as it connects to ComfyUI (`FeatureFlags`). It
ends with a defect, so `Effect.catchTag` and a retry of typed errors do not see it. The client's other
calls, `Run` among them, go on.

All callers of a host share its connection to ComfyUI, so `Events` gives each of them the events of
the others' prompts, with the text in them: what a node shows while it runs (`ProgressText`, such as
a language model's answer as it is written), each chat message (`ChatOutput`) and, when a chat waits
for its user, the whole chat so far (`ChatWaiting`). ComfyUI also sends some nodes' `ProgressText` to
every client, so that of a prompt queued in a browser reaches the host's callers too. Give a host's
token only to callers who may read each other's prompts.

To change what a call does for every caller, put `ComfyClient.layerReplacing` in front of the client
you have. Its function gets that client and gives the calls to answer in its place, with the same
payloads, answers and errors; every other call passes through. This one frees GPU memory and runs once
more when a run is out of it, over a server, a host or a pool alike. A pool of several servers refuses
`FreeMemory`, as nobody says which one to free, and then the run is only sent again:

```ts
const Retrying = ComfyClient.layerReplacing((comfy) => ({
  Run: (payload) =>
    Stream.catchTag(comfy("Run", payload), "RunFailed", (error) =>
      ComfyError.isOutOfMemory(error)
        ? Stream.unwrap(
            Effect.as(
              Effect.ignore(comfy("FreeMemory", { unloadModels: true, freeMemory: true })),
              comfy("Run", { ...payload, promptId: undefined })
            )
          )
        : Stream.fail(error)
    )
})).pipe(Layer.provide(Comfy))
```

Handlers that need a service come from an effect: give `layerReplacing` a function that returns one.
`RunTemplate` queues its prompt without calling `Run`, so replace both to change every run.

To show whether ComfyUI is reachable, read `ComfyConnection.state` (`Idle`, `Connecting`,
`Connected`, `Reconnecting`, `GaveUp`, the current one first), or provide
`ComfyConnection.ConnectionHooks` (`onConnect`, `onDisconnect`) to the connection's layer. A remote
client observes its own socket to the host with Effect's `RpcClient.ConnectionHooks`. ComfyUI's
socket has no heartbeat, so once it has been silent for `probeAfter` (30 seconds by default) the
connection asks ComfyUI for its queue over HTTP, and opens a new socket when ComfyUI does not answer
or the socket missed a change of the queue: a socket a tunnel or NAT dropped without closing it does
not stay `Connected`. `probeAfter: false` turns this off. The socket stays open for as long as
the layer lives; `closeAfter` closes it once nobody has listened for that long.

Writes invalidate `ComfyRpcs.ReactivityKeys` in Effect's `Reactivity`, so an `AtomRpc` or Effect UI
query with those `reactivityKeys` reads again: `UploadAsset` refreshes the queries on `assets`, a `Run`
those on `queue`, `history`, `assets` and `assetTags` when it ends. Every key is invalidated each time
ComfyUI's socket connects, as ComfyUI may have restarted meanwhile, and in a pool each time a server
that was unhealthy is healthy again. Key a query of one asset as
`{ [ComfyRpcs.ReactivityKeys.assets]: [id] }` (which, like `assets`, also wakes on other asset changes
and reconnects), or ``[`${ComfyRpcs.ReactivityKeys.assets}:${id}`]`` to wake only on mutations of that id.
The client uses Effect's own `Reactivity.layer`, which
the atoms and queries built in the same program share; for a `Reactivity` of your own, provide it to
`ComfyConnection.layerWithoutReactivity`. A remote client of a host invalidates nothing by itself.

To stream a run to a browser from your own server on `effect/http`, `RunSse.fromEvents` turns a
`Run` stream into a `text/event-stream` response: one event per `RunEvent`, named by its tag, with
its data as `ComfySchema.RunEvent` encodes it, and a last `error` event when the run fails.
`RunSse.fromStates` sends `PromptState` snapshots instead, told apart by their `_tag`. A comment every 15 seconds keeps a proxy
from closing a quiet response, and a client that goes away stops the run in ComfyUI. The events carry
no ComfyUI error body or Python traceback:

```ts
const RunRoute = HttpRouter.add(
  "POST",
  "/run",
  Effect.gen(function* () {
    const { workflow } = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ workflow: ApiWorkflow.ApiWorkflow }))
    const comfy = yield* ComfyClient.ComfyClient
    return yield* RunSse.fromStates(PromptState.fold(comfy("Run", { workflow })))
  })
)
```

A ComfyUI that starts and stops with its machine (a rented GPU, an autoscaled pod) is waited for
with `ComfyLifecycle`: `waitUntilReady` until it answers with the node classes you name, `warmup` to
run small workflows that load the models, and `drainWhenIdle` until nothing runs or waits in its
queue, each bounded and failing with what it last found. `ComfyLifecycle.layer` does the three around
the layers built on it, which start once ComfyUI is ready and stop taking work before it drains. In a
pool made with `ComfyBackends.layerDynamic`, `PoolLifecycle.join` (from `effect-comfy/pool`) adds a
backend once it is ready and warm, and `PoolLifecycle.leave` removes it once it is idle.

To test code that uses the client, give it `FakeComfy.layerClient` from `effect-comfy/testing`: a
fake ComfyUI in memory, with no server or GPU, that sends ComfyUI's messages in ComfyUI's order.
It doesn't check the workflow: one that ComfyUI refuses runs there too. To have it checked, use
`DryRun.layer`. `FakeComfy.layerClientWith` decides what each prompt does, and `FakeComfy.Fake` tells
the test what the code queued and uploaded:

```ts
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { FakeComfy, Samples } from "effect-comfy/testing"

const OutOfMemory = FakeComfy.layerClientWith({
  onPrompt: () =>
    Effect.succeed(
      FakeComfy.Outcome.cases.Fail.make({
        nodeId: "3",
        exceptionType: "torch.OutOfMemoryError",
        message: "CUDA out of memory"
      })
    )
})

layer(OutOfMemory)("paint", (it) => {
  it.effect("reports a prompt that runs out of memory", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const error = yield* Effect.flip(ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img })))
      assert.instanceOf(error, ComfyError.RunFailed)
      const fake = yield* FakeComfy.Fake
      assert.deepStrictEqual(yield* fake.submittedWorkflows, [Samples.txt2img])
    })
  )
})
```

`FakeComfy.layer` and `FakeComfy.layerWith` serve the same fake on your `HttpServer`, with a
`ComfyHost` at `/rpc`, to test over a real network.

To run your app's own code without a GPU, give it `DryRun.layer({ objectInfo })`, with your
server's node classes, or `DryRun.layerFromClient`, which reads them once from a real
`ComfyClient` and sends it nothing else. Each prompt is checked as ComfyUI checks it and refused
with ComfyUI's `PromptValidationError`; one that passes runs to made-up outputs, a PNG for each
image, and fails where ComfyUI would for saving outside its output folder. `DryRun.DryRun` lists
every call, the workflows queued and the files uploaded. A dry run has none of the workflows and
templates of your server: save those your code runs with `SaveWorkflow` first. It takes a file it
can't know of, in a folder (`pasted/cat.png`) or among the outputs (`cat.png [output]`), as there.

To replay a real ComfyUI's answers in tests, record them with `Cassette.layerRecordFile(path)` over
a `ComfyClient`, then provide `Cassette.layerReplayFile(path)`: each call gets the answer recorded
for its procedure and payload, in order, and a call with none dies with `Cassette.NoRecording`.
Streams replay their elements at once, or at their recorded times when you provide
`Cassette.RecordedDelays` as `true`. A cassette never holds the partner nodes' API key or token,
nor a Python traceback, but it holds the prompts, workflows and images that went through, and the
server's error messages and log: they are your data, so read a
cassette before you commit it.

## Several ComfyUIs as one

`ComfyBackends` is the pool, and `MultiHost` serves it, as `comfy serve` does:

```ts
import { createServer } from "node:http"
import { NodeHttpServer, NodeRuntime, NodeSocket } from "@effect/platform-node"
import { Config, Effect, Layer } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { MultiHost } from "effect-comfy/host"
import { ComfyBackends } from "effect-comfy/pool"

const Pool = ComfyBackends.layer({
  "gpu-0": { connection: { baseUrl: new URL("http://127.0.0.1:8188") } },
  "gpu-1": { connection: { baseUrl: new URL("http://192.168.1.20:8188") } }
})

const Host = Layer.unwrap(
  Effect.gen(function* () {
    return MultiHost.layer({
      token: yield* Config.Redacted("COMFY_HOST_TOKEN"),
      adminToken: yield* Config.Redacted("COMFY_HOST_ADMIN_TOKEN"),
      rateLimit: { limit: 600, window: "1 minute" }
    })
  })
)

HttpRouter.serve(Host).pipe(
  Layer.provide(Pool),
  Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]),
  Layer.provide(NodeHttpServer.layer(createServer, { port: 8189, host: "127.0.0.1" })),
  Layer.launch,
  NodeRuntime.runMain
)
```

Without an `adminToken`, `token` makes every call. With one, only the admin's drains a ComfyUI, takes it back, resets its circuit
and reads its log. Whoever has `token` still reads everyone's prompts and can clear a queue. `rateLimit` counts all callers
together unless you give it a `key`. For one program without a host, `ComfyPool.layerComfyClient()` over the same `Pool` gives a
`ComfyClient`. [Example 11](https://github.com/mannyc2/effect-comfy/blob/main/examples/src/11-multi-backend-host.ts) adds
routing by model, metrics and `ClusterControl`.

- A prompt goes to the server with the least to do. When that one can't be reached, or lacks a model or
  a node pack that the prompt names, the next one gets it, unless the first may have queued it already.
- A file you upload is copied to each server that a run needs it on. When the pool has no record of the
  file, because it started again or the file came another way, it asks the servers for it, with one short
  request to each. When they have different files of that name, or one can't be read to compare, the run
  fails and says so.
- An output stays on the server that made it, and says in `backend` which one that is.

The guide [Use several GPUs as one](https://github.com/mannyc2/effect-comfy/blob/main/apps/docs/guides/several-gpus.md)
shows what happens when a server goes away, how to keep a model on its server, and how to choose one yourself.

## Running single nodes

A workflow runs as a whole. A session runs one node at a time, or a few as one step, so that a program
can look at what came out and decide what to run next. Models stay loaded and pictures and latents
stay in ComfyUI: the program holds references to them, and the next call takes those.

It needs a small add-on in ComfyUI: copy the folder
[`comfyui/effect-comfy-bridge`](https://github.com/mannyc2/effect-comfy/tree/main/comfyui/effect-comfy-bridge)
into ComfyUI's `custom_nodes` and restart it. A ComfyUI that `effect-comfy/local` starts has it already. Without it, `NodeSession.layer` fails with
`BridgeMissing`, and with a version that does not fit with `BridgeMismatch`.

```ts
import { ComfyConnection } from "effect-comfy"
import { Graph } from "effect-comfy/graph"
import { NodeSession, ValueInfo } from "effect-comfy/session"
import * as Nodes from "./nodes.ts" // comfy codegen --out src/nodes.ts

const program = Effect.gen(function* () {
  const session = yield* NodeSession.NodeSession
  const [model, clip, vae] = yield* session.run(
    Nodes.CheckpointLoaderSimple({ ckpt_name: "v1-5-pruned-emaonly.safetensors" })
  )
  const { negative, positive } = yield* session.run({
    positive: Nodes.CLIPTextEncode({ text: "a fox in the snow", clip }),
    negative: Nodes.CLIPTextEncode({ text: "blurry", clip })
  })
  const latent_image = Nodes.EmptyLatentImage({ width: 512, height: 512 })
  const sample = (seed: number) => session.run(Nodes.KSampler({ model, positive, negative, latent_image, seed }))

  let latent = yield* sample(1)
  if (ValueInfo.hasNaN(yield* session.inspect(latent))) {
    latent = yield* sample(2) // the model is still loaded
  }
  const images = yield* session.run(Nodes.VAEDecode({ samples: latent, vae }))

  // The nodes that made `images`, with the seed that worked, as an ordinary workflow.
  return Graph.compile({ saved: Nodes.SaveImage({ images, filename_prefix: "fox" }) }).workflow
})

const Session = NodeSession.layer().pipe(
  Layer.provide(ComfyConnection.layer({ baseUrl: new URL("http://127.0.0.1:8188") })),
  Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
)

program.pipe(Effect.provide(Session), NodeRuntime.runMain)
```

- **What `run` gives.** An `INT`, `FLOAT`, `STRING` or `BOOLEAN` output is a plain value. Anything else is
  a `Held`, which any input of its type takes. `inspect` says what a held value is (its shape, type,
  range, and whether it has NaN), `pictures` reads an `IMAGE` or `MASK` as PNG files, and `give` hands
  ComfyUI a picture. `report` runs a node for what it saves, such as `SaveImage`.
- **Each call runs its nodes once**, also when ComfyUI's cache has the answer or the connection drops as
  the step is queued. Calling `run` again runs them again, `Effect.retry` too, unless both calls have
  the same `promptId`. Reading a node that was run uses the values it gave. Asking for one output holds
  only that one, and reading another of the same node then fails rather than run the node again.
- **A step that fails leaves the earlier values as they were.** Give a paid node a step of its own, so
  that another node's failure does not lose its result.
- **Values are released** when the layer's scope closes: when the program ends, fails or is interrupted.
  `release` lets go of one earlier. If the program is killed, ComfyUI lets go of them after the session's
  `lease`, 5 minutes unless you set it.
- **It talks to one ComfyUI, not to a host or a pool**, since the values are in one server's memory. The
  compiler says so: `NodeSession.layer` needs a `ComfyConnection`.

How it works, and what to know of ComfyUI's memory, is in
[docs/single-nodes.md](https://github.com/mannyc2/effect-comfy/blob/main/docs/single-nodes.md).

## Types from your ComfyUI

TypeScript 7.1 or later can ask your running ComfyUI which workflows are saved in it, what their inputs are,
and which models it has. Your editor then suggests all of these, and a wrong input is an error as you write it:

```ts
SavedWorkflow.make("portraits/fox.json", { "Positive.txt": "a fox in the snow" }) // an error: it has no such input
SavedWorkflow.make("portraits/fox.json", { "KSampler.steps": "30" }) // an error: this one takes a number
```

A workflow you save in ComfyUI, or a model you add, shows up within about ten seconds. To set it up:

1. Run `npm install effect-comfy@latest` and `npm install --save-dev effect-comfy-cli@latest typescript@7`.
   `effect-comfy` has to be 0.0.8 or newer. The program that TypeScript asks through is in `effect-comfy-cli`, and
   needs Node 22.19 or newer.
2. Name the package in the `tsconfig.json` that includes your code (`tsconfig.app.json` in a project made by Vite),
   with the address of your ComfyUI:

   ```json
   {
     "contentMappers": [{ "package": "effect-comfy-cli", "options": { "url": "http://127.0.0.1:8188" } }]
   }
   ```

   If `tsc --init` wrote that file, take out `declaration` and `declarationMap`: a project that writes declaration
   files gets no types.

3. Call `tsc` with `--runExternalCode`, in CI too. Without it, `tsc` runs no package's program and refuses the
   project. In VS Code, install Microsoft's extension
   [TypeScript 7](https://marketplace.visualstudio.com/items?itemName=TypeScriptTeam.native-preview), set
   `js/ts.experimental.useTsgo` to `true`, and trust the folder: the TypeScript that comes with VS Code is older.
4. To see that it works, misspell an input of a saved workflow. TypeScript then reports it.

Good to know:

- **Node classes still come from `comfy codegen`.** These types are the models and the saved workflows.
- **Your code compiles without a ComfyUI too**, in CI or on another computer. A workflow that TypeScript knows
  nothing of takes any inputs, and `RunTemplate` checks them when it runs, as it always does.
- **A model name is only suggested.** Any other string compiles.
- **Your file names stay out of what you publish.** TypeScript would write these types into a build's
  declaration files, so a project with `declaration` or `composite` gets none of them, unless it has `noEmit` too.
  Leave those two to the config you build with. What a text input holds, such as a prompt, is never part of the
  types.
- **Environment variables win over `url`:** `COMFYUI_URL`, `COMFYUI_USER`, `COMFY_HOST_URL`,
  `COMFY_HOST_TOKEN` and `COMFY_BACKEND`, as for the `comfy` command. So an address you'd rather not commit can go
  in `COMFYUI_URL`. A host's token goes in `COMFY_HOST_TOKEN`, never in `options`.
- **An editor starts no ComfyUI.** With `COMFY_LOCAL` and no `url`, or through a host that starts ComfyUI on demand, the
  types come from that ComfyUI while it runs, and it still stops when it is idle.
- **Delete the file `comfy models` wrote,** if you have one: TypeScript can report an error in it once its names differ
  from the server's. Older versions of TypeScript ignore the setting, and that command is for them.
- **When types are missing,** or a workflow takes any inputs, `TS_CONTENT_MAPPER_DEBUG=1 tsc --runExternalCode` shows
  why. It prints the names of your workflows and models too, and the `options`, so look before you share it. A
  ComfyUI that takes more than five seconds adds nothing to a run of `tsc`, and its types get to an editor when it is
  done.
- **Error TS18069** means that the program did not run. Check that `node --version` is 22.19 or newer where TypeScript
  runs. If it is, the command above shows the program's own error.
- **Through `comfy serve`,** a new model can take a minute longer, and the host has to be 0.0.8 or newer too. If it
  serves several ComfyUIs, name one with `COMFY_BACKEND`, so that all types come from that one. Without it there are
  none, unless the host runs with `--userdata-backend` or `--storage shared`. Then they can still miss that a ComfyUI
  has restarted, or has got a model that another one had.
- **When types look out of date,** restart the editor's TypeScript server. The program notices new custom nodes by
  ComfyUI's restart, and a ComfyUI older than 0.47 does not say that it has restarted.

## Starting ComfyUI on demand

`effect-comfy/local` starts a ComfyUI that is on your computer, in a folder or as a Docker image, when a
program needs it. Programs that run at once share it. It takes its models out of the GPU's memory 5 minutes
after the last prompt or call, and stops after 30 minutes without use (`unloadAfter`, `stopAfter`).

```ts
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Console, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"
import { LocalComfy } from "effect-comfy/local"

const local = LocalComfy.docker({
  image: "my-comfyui",
  // Mount what should stay: a stopped container is removed before the next one starts.
  options: ["--gpus", "all", "--volume", "/home/me/models:/comfyui/models"]
})
// or LocalComfy.folder({ path: "/home/me/ComfyUI" })

const Comfy = ComfyClient.layerFromConnection.pipe(
  Layer.provide(LocalComfy.layer(local)),
  Layer.provide([NodeServices.layer, NodeSocket.layerWebSocketConstructor, FetchHttpClient.layer])
)

Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  yield* Console.log(yield* comfy("GetSystemStats"))
}).pipe(Effect.provide(Comfy), NodeRuntime.runMain)
```

- `layer` fails with `ComfyNotStarted` and the end of ComfyUI's log when it cannot start. `layerLazy` starts it
  at the first call, for a server that may not need it. Both start it again for a call after it has stopped.
- `LocalComfy.stop` stops it at once.
- Once you follow a prompt or the queue, the checks on it never start it again, and neither do calls you mark with
  `ComfyClient.ifRunning`, for a display that asks again and again.
- Single nodes work in it without installing the add-on, which this package brings.
- It needs Linux or a Mac and ComfyUI 0.46 or newer, and installs neither ComfyUI nor Python.
- A copy of `effect-comfy-bridge` in ComfyUI's `custom_nodes` has to be of 0.0.10 or newer too, or gone.

How it works, and what counts as use, is in
[docs/on-demand.md](https://github.com/mannyc2/effect-comfy/blob/main/docs/on-demand.md).

## Drawing a workflow

`effect-comfy/draw` makes a picture of a workflow to share, as ComfyUI's editor shows it but without a
browser: in the Nodes 2.0 look or the classic one, as a PNG or an SVG.

![A text-to-image workflow in the Nodes 2.0 look, in a window, with the image it made on its Save Image node and blurred behind the window](https://raw.githubusercontent.com/mannyc2/effect-comfy/main/docs/images/draw.png)

![The same workflow in the classic look](https://raw.githubusercontent.com/mannyc2/effect-comfy/main/docs/images/draw-classic.png)

It draws with four packages that the rest of the library does without. They are optional peer
dependencies, so install them beside it:

```sh
npm install @effect-diagram/render @effect-diagram/scene @effect-diagram/text @resvg/resvg-wasm
```

`comfy draw workflow.json` does all of this
[from the command line](https://github.com/mannyc2/effect-comfy#drawing-a-workflow). In your own code:

```ts
import { Backdrop, Frame, Layout, Look, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { EditorWorkflow, type NodeSpec } from "effect-comfy/workflow"

const draw = Effect.fnUntraced(function* (json: unknown, specs: Record<string, NodeSpec.NodeSpec>) {
  const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(json), specs)
  return yield* WorkflowImage.png(view, {
    layout: Layout.tidy, // Layout.saved unless given
    look: Look.classic, // Look.nodes2 unless given
    size: Frame.sizes.og, // what the workflow needs unless given
    frame: Frame.window({ title: "Galaxy in a bottle", backdrop: Backdrop.picture() })
  })
})
// Needs WorkflowImage.layer, and the FileSystem and Path of your platform.
```

A workflow does not say what the values it saved are called, so `specs` holds the definitions of its
classes, as for `EditorWorkflow.toApi`. A class without one is still drawn, with its values but not
their names, and the view lists it in `guessed`. A workflow in the API format has no layout:
`EditorWorkflow.fromApi` gives it one. With `nodeIds: "keep"` its nodes keep the ids that a run's
outputs and errors have for them, and with `unplaceable: "drop"` a value that the editor has no place
for is left out, rather than refused.

`Layout.saved` has the nodes where the workflow's author put them. The others lay it out anew, for a
picture of the size you ask for: `tidy` is the easiest to read, `steps` has a column for each step,
`rows` goes on in rows below, and `cards` puts the nodes close together with labels in place of the
links. `WorkflowView.withoutNotes` leaves out the author's notes, as `comfy draw` does with these.

`Look.nodes2` and `Look.classic` are the editor's two looks. From about 20 nodes on, their text is too small
to read in a picture of 1200 by 630 pixels. `Look.overview` is for those: each node is a tile with its title
and the one value that tells most of it, such as the model it loads or the first words of a prompt. Give it
a new layout too, since with `Layout.saved` the tiles are as far apart as the whole nodes were.

`Backdrop.picture` puts the image that the workflow made behind the window, blurred, when the view shows
one (`WorkflowView.withPictures`). The others are `aurora`, `gradient`, `dots`, `blueprint` and `none`,
and without one it is a gradient in the colors of the theme.

`Card.frame` is for the result rather than the workflow: the picture, large, with what made it, which
`Recipe.make` of `effect-comfy/workflow` reads from the prompt that ComfyUI ran:

```ts
import { Card, Layout, Look, WorkflowImage, type WorkflowView } from "effect-comfy/draw"
import { type ApiWorkflow, type NodeSpec, Recipe } from "effect-comfy/workflow"

const card = (
  view: WorkflowView.WorkflowView,
  picture: WorkflowView.Picture,
  ran: ApiWorkflow.ApiWorkflow,
  specs: Record<string, NodeSpec.NodeSpec>
) =>
  WorkflowImage.png(Card.outline(view), {
    layout: Layout.tidy,
    look: Look.overview,
    frame: Card.frame({ pictures: [picture], recipe: Recipe.make(ran, specs) }),
    embed: false // or the file has the whole workflow
  })
```

**The image holds the workflow** as its author saved it, prompts and file names included, so that ComfyUI opens it when the
image is dropped on the editor. `embed: false` leaves it out. Many sites strip it from what is
uploaded to them. A view of a part (`makePart`, `makeInside`) has only that part to give, and `WorkflowView.picture` takes
out what a picture's own file says, such as the workflow that made it. `WorkflowView.secrets` finds widgets such as
`api_key`, which a workflow saves and shows as any other value.

A view can be of some nodes only (`WorkflowView.makePart`) or of the inside of a subgraph
(`makeInside`). It can show the pictures a run made on the nodes that made them (`withPictures`) and
the node a run failed at (`withFailure`), and point at nodes (`withHighlight`, `withIds`).
`Theme.fromFile` reads a theme exported from ComfyUI's settings. `WorkflowImage.scene` gives the
drawing as an [effect-diagram](https://github.com/mannyc2/effect-diagram) scene, whose marks say which
part of the workflow they are (`node-3`, `link-7`, `reroute-2`, `group-0`), for a diagram or a film of
your own.

`WorkflowGeometry.make` says where everything is in that picture, as data: each node with its sockets and
widgets, the way of each link, and the groups. With it a page can point at a part of the picture.

A web page can draw too, without a server that sees the workflow. It gives `Fonts.layerFrom` the typefaces,
which are in this package's `fonts` folder (`effect-comfy/fonts/inter-400.ttf` and so on), and
`WorkflowImage.svg` needs nothing else. A canvas can make a PNG of that, so such a page never loads resvg.
Bun's bundler and esbuild still look for it: install `@resvg/resvg-wasm`, or mark `@resvg/*` as external. A
large workflow can take seconds to lay out, so draw in a worker to keep the page responsive.

```ts
const fonts = Fonts.layerFrom((file) =>
  Effect.tryPromise(async () => new Uint8Array(await (await fetch(`/fonts/${file}`)).arrayBuffer()))
)
```

An SVG holds its typefaces, some 180 KB at the least. A page that shows many can load them in its own CSS and
draw with `typefaces: false`, which leaves them out.

What is not in the picture:

- what a custom node draws with JavaScript of its own: such a node shows its inputs and outputs, and
  those of its values that are text, numbers or switches, some without a name;
- in Nodes 2.0, the editors for a curve, a range, a crop, bounding boxes, layers, a painting, or two
  images to compare: a box with a few words is in their place or, for all but the first two, the
  picture you give for the node;
- a theme's stylesheet, and its picture behind the canvas unless the file holds that as a small tile of
  a few colors;
- links that end in the air, price and BETA badges, warnings about missing models, and the pictures in
  a note, which show as their descriptions;
- in a PNG, text in any other script than Latin, Greek and Cyrillic, unless you give
  `WorkflowImage.layerWith` a font file for it: `Fonts.systemFiles` finds the system's for Chinese,
  Japanese and Korean, and `Fonts.missing` says what a drawing lacks.

## Prompt skills and in-ComfyUI language models

Every picture and video model was trained on prompts of one form: prose, named fields, or JSON with a
place for each thing. `effect-comfy/skills` has a skill for each of 18 models that says how to write its
prompts, as an Effect `Skill`: Krea 2, MOSS-Image, FLUX.2 [klein], FLUX 3 Klein, Qwen-Image, Ideogram 4,
MiniMax H3, LTX-2.5, Wan 2.2 and more. Any Effect `LanguageModel` can write with one:

```ts
import { Effect, Option } from "effect"
import { LanguageModel } from "effect/ai"
import * as Skills from "effect-comfy/skills"

const promptFor = Effect.fnUntraced(function* (workflow: ApiWorkflow.ApiWorkflow, request: string) {
  const skill = yield* Effect.fromOption(Skills.forWorkflow(workflow))
  const { text } = yield* LanguageModel.generateText({
    prompt: [
      { role: "system", content: Skills.systemMessage(skill) },
      { role: "user", content: request }
    ]
  })
  return text
})
```

`Skills.forWorkflow` finds the model that makes the workflow's picture, and `Skills.forModel` reads the
name of a model's file. Neither asks a language model or guesses: a model without a skill gives `None`.
So does a workflow that changes a picture it is given, since our skills are for whole pictures and videos.
A skill can also be named, as `Skills.krea2`.

`forWorkflow` reads what ComfyUI runs, the API format. `EditorWorkflow.toApi` makes that of a workflow in
the editor's format, and partner nodes, whose models run elsewhere, need ComfyUI's node classes too, as
`Skills.forWorkflow(workflow, { specs })`.

To add a skill of your own, put it in the list they choose from. One with the name of a bundled skill
takes its place:

```ts
const mine = yield * Skill.fromFiles({ "SKILL.md": markdown })
Skills.forModel("my_model_v3.safetensors", [...Skills.all, mine])
```

Its header says which models it is for:

```yaml
metadata:
  model-files: my model # how the names of the model's files begin; `my_model_4` would be another model
  clip-type: my_model # the CLIPLoader's type, if no other model has the same
  makes: image # or video, or edit for a change to a given picture
```

When a request names no model, `Skills.choose` has a language model choose one. It reads what each skill's
description says of its model and nothing else, so give it the skills for the models you have:

```ts
import { DecisionModel } from "effect/ai"
import { ComfyClient, LanguageDecisionModel } from "effect-comfy"

const forRequest = Effect.fnUntraced(
  function* (request: string) {
    const comfy = yield* ComfyClient.ComfyClient
    const files = yield* comfy("ListModels", { folder: "diffusion_models" })
    return yield* Skills.choose(request, Skills.forModels(files))
  },
  Effect.provideServiceEffect(DecisionModel.DecisionModel, LanguageDecisionModel.make)
)
```

`choose` asks Effect's `DecisionModel`. `LanguageDecisionModel` makes one of any `LanguageModel`. A provider with
decisions of its own, such as `OpenAiDecisionModel`, takes its place. `comfy write-prompt` does the same when you
leave out `--for`, also with the models in `checkpoints`, and says what it chose. When no model stands out, the
first in the list is taken, so put your favorite first: `Skills.forModels(files, [Skills.krea2, ...Skills.all])`.

A description says that a model is good at something only where its
maker or a benchmark shows it, and the skill's `good-at-source` has the address.

A maker's own skill works too, as it is and from your own disk. MiniMax has one for H3 and
[one for H3 Image](https://github.com/MiniMax-AI/MiniMax-H3-Image/tree/main/skills), under a license that
does not let us copy them here:

```sh
npx skills add MiniMax-AI/MiniMax-H3 --skill h3-prompt-writing
comfy write-prompt "a fox crosses a frozen lake" --for .claude/skills/h3-prompt-writing
```

As always, `--model` (or `COMFY_PROMPT_MODEL`) or `--clip` names the language model that writes.

Such a skill is written for a coding agent, which opens the files that it names. A language model alone
cannot, so `Skills.systemMessage` gives it the files with the instructions:

```ts
const withTheirs = Effect.fnUntraced(function* (folder: string, request: string) {
  const fs = yield* FileSystem.FileSystem
  const theirs = yield* Skill.fromFiles({
    "SKILL.md": yield* fs.readFileString(`${folder}/SKILL.md`),
    "references/base-en.txt": yield* fs.readFileString(`${folder}/references/base-en.txt`)
  })
  return yield* LanguageModel.generateText({
    prompt: [
      { role: "system", content: Skills.systemMessage(theirs) },
      { role: "user", content: request }
    ]
  })
})
```

Coding agents install the same skills from the repository, one model's or all in one:

```sh
npx skills add mannyc2/effect-comfy --skill krea-2
npx skills add mannyc2/effect-comfy --skill comfyui-prompts
```

Where a model's maker published how to write its prompts under a license that allows it, the skill has
those words. [NOTICE](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/NOTICE)
says which, and what was changed. The others are our own.

`ComfyLanguageModel` runs a language model in ComfyUI itself, with its `CLIPLoader` and `TextGenerateV2`
nodes, so writing a prompt needs no other server and no API key:

```ts
import { ComfyLanguageModel } from "effect-comfy"

const localWriter = ComfyLanguageModel.model("qwen3vl_4b_fp8_scaled.safetensors", { type: "krea2" })
```

## Entry points

| Import                  | What it holds                                                                                                                                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effect-comfy`          | The client: `ComfyClient`, `ComfyConnection`, `ComfyRpcs`, `ComfyError`, `ComfyHost`, `ComfyLanguageModel`, `LanguageDecisionModel`, `ComfyUploads`, `SavedWorkflow`, `RunSse`, `ComfyLifecycle`, and those named below                                                                                                               |
| `effect-comfy/pool`     | In-process multi-backend pooling: `ComfyBackends`, `ComfyPool`, `ComfyRouter`, `PromptDirectory`, `PoolRouting`, `PoolAffinity`, `PoolLifecycle`, `PoolHooks`, `PoolSchema`, `PoolError`                                                                                                                                              |
| `effect-comfy/host`     | Multi-backend fleet host & control plane: `MultiHost`, `ClusterControl`, `ClusterRpcs`, `HostObservability`, `HostSchema`                                                                                                                                                                                                             |
| `effect-comfy/workflow` | The workflow formats without a server: `ApiWorkflow`, `EditorWorkflow`, `NodeSpec`, `NodeSuggestions`, `PngMetadata`, `PromptElement`, `Recipe`, `Template`, `Workflow`, `WorkflowProblem`                                                                                                                                            |
| `effect-comfy/draw`     | A workflow as a picture: `WorkflowView`, `WorkflowImage`, `WorkflowGeometry`, `Layout`, `Look`, `Theme`, `Frame`, `Card`, `Backdrop` and `Fonts`, with the packages named under [Drawing a workflow](#drawing-a-workflow)                                                                                                             |
| `effect-comfy/graph`    | `Graph` (the typed builder), `NodeCodegen` (what `comfy codegen` writes), `ModelCodegen` (what `comfy models` writes), `SavedWorkflowCodegen` (the types of your saved workflows) and `GraphCodegen` (what `comfy to-ts` writes)                                                                                                      |
| `effect-comfy/records`  | `RunRecorder` writes and `RunRecords` keeps a file for each run. `RunRecord` is the format, `RunDiff` compares two, `RunTimeline` exports one, `RunHistory` finds why one failed or was slow, `RunNotes` and `RunInside` tell what went on inside ComfyUI, `RunProfile` what the GPU did in a step, and `RunWords` says it in English |
| `effect-comfy/session`  | `NodeSession` (runs single nodes, with the `effect-comfy-bridge` add-on in ComfyUI), `ValueInfo` (what a value is) and `SessionError`                                                                                                                                                                                                 |
| `effect-comfy/local`    | `LocalComfy` (a ComfyUI on this computer that starts on demand and stops when idle) and `LocalError`                                                                                                                                                                                                                                  |
| `effect-comfy/cli`      | `RpcCli`: any `RpcGroup` as command-line subcommands                                                                                                                                                                                                                                                                                  |
| `effect-comfy/mcp`      | `RpcMcp` and `TemplateTools`: any `RpcGroup`, and workflows, as MCP tools                                                                                                                                                                                                                                                             |
| `effect-comfy/skills`   | How to write a prompt for each picture and video model, as Effect `Skill`s, and which of them a model or a workflow needs                                                                                                                                                                                                             |
| `effect-comfy/testing`  | `FakeComfy`, a fake ComfyUI to test against, on your server or in memory, `Samples`, the data it serves, `DryRun`, your code run without a GPU, and `Cassette`, a ComfyUI's answers recorded and replayed                                                                                                                             |

`effect-comfy` also has `ComfySchema` (the types of every call), `ComfyEvents` (what ComfyUI sends over
its WebSocket), `ComfyPreflight` (checks a workflow before it is queued), `ComfyTrace` (a run as tracing
spans), `PromptState` and `QueueState` (a prompt and the queue as they stand, for a UI), `ImageInfo` (a
picture's format and size), `UploadStream` (an upload read as it is sent), `RpcGuards` (what a host asks
of its callers) and `ComfyHandlers` (the calls themselves, for a server of your own).

`effect-comfy/workflow`, `effect-comfy/graph` and `effect-comfy/skills` need no HTTP client or socket, so they suit a
browser bundle or a build script.

## What it promises

Each promise a caller relies on, and the tests that check it. A row without a test is a gap to close.

| Promise                                                                                                                                               | Checked by                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retrying a call with the same prompt id never queues the prompt twice, however requests fail                                                          | [prompts.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/internal/prompts.test.ts), [ComfyRpcs.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/ComfyRpcs.test.ts)                                                                                                                                                         |
| A server that is down, one that refused, and one whose answer changed are different errors, and none names the server's address                       | [Answers.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/Answers.test.ts), [Unreachable.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/Unreachable.test.ts)                                                                                                                                                              |
| A host refuses calls without its token, and its errors never repeat a wrong one                                                                       | [RemoteClient.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/RemoteClient.test.ts), [RpcGuards.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/RpcGuards.test.ts)                                                                                                                                                        |
| A host never sends a defect's message to its callers                                                                                                  | [RpcGuards.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/RpcGuards.test.ts)                                                                                                                                                                                                                                                                                   |
| Through a host, a run whose caller's connection drops leaves its prompt when the caller has its id; one the caller stops cancels it                   | [HostCallers.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/HostCallers.test.ts)                                                                                                                                                                                                                                                                               |
| An editor workflow converts to the API format as ComfyUI's Export (API) does, or every problem is reported with how to fix it                         | [workflow/editor](https://github.com/mannyc2/effect-comfy/tree/main/packages/effect-comfy/test/workflow/editor), [Properties.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/Properties.test.ts)                                                                                                                                                                |
| A workflow renumbered, or built with other ids, diffs as unchanged, and one value changed in it as that one change                                    | [ApiWorkflow.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/workflow/ApiWorkflow.test.ts)                                                                                                                                                                                                                                                                      |
| An API workflow converts to the editor's format and back to itself, gallery templates included, or every problem is reported with how to fix it       | [FromApi.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/workflow/FromApi.test.ts), [RoundTrip.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/recorded/RoundTrip.test.ts)                                                                                                                                                |
| A run reports the end of its prompt, and stopping it early interrupts or dequeues a prompt it queued, never one it found under its id                 | [Stopping.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/runs/Stopping.test.ts), [Properties.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/Properties.test.ts)                                                                                                                                                         |
| A validation report is read whatever a custom node puts in it, and a host drops every Python traceback from it                                        | [prompts.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/internal/prompts.test.ts), [HostSecrets.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/HostSecrets.test.ts)                                                                                                                                                     |
| MCP tools return a declared failure as an error result (`isError`) carrying the whole error, not only its message                                     | [RpcMcp.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/mcp/RpcMcp.test.ts)                                                                                                                                                                                                                                                                                     |
| A run still ends when its socket drops while the prompt finishes, and when the socket stays down                                                      | [Network.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/runs/Network.test.ts)                                                                                                                                                                                                                                                                                  |
| A run fails once ComfyUI has not answered for `unreachableAfter`, though the socket stays busy, and leaves its prompt only when the caller has its id | [Network.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/runs/Network.test.ts)                                                                                                                                                                                                                                                                                  |
| A run whose prompt leaves the queue without reaching the history fails with `PromptNotFound`                                                          | [WatchPrompt.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/runs/WatchPrompt.test.ts)                                                                                                                                                                                                                                                                          |
| A run with the id of a prompt ComfyUI has follows it, queueing nothing and uploading nothing again; an interrupted one is queued again                | [PromptIds.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/runs/PromptIds.test.ts)                                                                                                                                                                                                                                                                              |
| `QueueStatus` keeps reading the queue while its socket is down, and fails once ComfyUI has not answered for `unreachableAfter`                        | [Queue.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/runs/Queue.test.ts)                                                                                                                                                                                                                                                                                      |
| A connection reports each state of its socket, and runs its hooks as it connects and drops, though a hook fails                                       | [ComfyConnection.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/ComfyConnection.test.ts)                                                                                                                                                                                                                                                                       |
| `FakeComfy.layerClient` gives a client the events, outputs, errors and history it gets from `FakeComfy.layer` over TCP                                | [transports.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/testing/fake/transports.test.ts)                                                                                                                                                                                                                                                                    |
| A dry run refuses each prompt a recorded ComfyUI refused with the report ComfyUI gave                                                                 | [refusing.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/testing/dryRun/refusing.test.ts)                                                                                                                                                                                                                                                                      |
| A replayed cassette gives back the values, errors, stream elements and bytes it recorded, and holds no API key or token                               | [roundTrip.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/testing/cassette/roundTrip.test.ts), [recording.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/testing/cassette/recording.test.ts)                                                                                                                            |
| A picture of a workflow, PNG or SVG, holds that workflow as its file has it, and none with `embed: false`                                             | [WorkflowImage.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/draw/WorkflowImage.test.ts)                                                                                                                                                                                                                                                                      |
| An SVG of a workflow is sound XML that loads no other file, whatever the workflow has for text                                                        | [WorkflowImage.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/draw/WorkflowImage.test.ts)                                                                                                                                                                                                                                                                      |
| Types from a running ComfyUI stay out of the declaration files a build writes, and code compiles without a ComfyUI                                    | [liveTypesInTypeScript.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/apps/cli/test/liveTypesInTypeScript.test.ts)                                                                                                                                                                                                                                                                        |
| Every prompt a recorded ComfyUI ran passes `Graph.validate` and `ComfyPreflight`, and each one it refused fails with what ComfyUI refused             | [GalleryProblems.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/recorded/GalleryProblems.test.ts), [ComfyPreflight.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/ComfyPreflight.test.ts)                                                                                                                               |
| No text someone wrote is in a run's record, wherever it came from: a prompt, a title, a file's name, an error, a custom node's input                  | [Privacy.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/Privacy.test.ts)                                                                                                                                                                                                                                                                               |
| Recording a run never fails it, changes what it emits or holds it up by more than about a second                                                      | [RunRecorder.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunRecorder.test.ts)                                                                                                                                                                                                                                                                       |
| A run whose program is killed leaves a record of how far it got, and runs at the same time damage no record                                           | [RunRecorder.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunRecorder.test.ts), [RunRecords.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunRecords.test.ts)                                                                                                                                        |
| Where a run's time went adds up to the whole run, and is told only from what the add-on in ComfyUI noted                                              | [RunInside.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunInside.test.ts), [RunNotes.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunNotes.test.ts)                                                                                                                                                |
| Why a run failed or was slow is read only from runs on the same ComfyUI and GPU, and where they leave it open, it says so                             | [RunHistory.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunHistory.test.ts), [RunHistory.memory.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunHistory.memory.test.ts), [RunWords.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunWords.test.ts) |
| What another run may still be making, or may have made unseen, is not offered to be made again                                                        | [RunHistory.twice.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunHistory.twice.test.ts), [RunHistory.test.ts](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/test/records/RunHistory.test.ts)                                                                                                                              |

## Examples

The repository's [examples](https://github.com/mannyc2/effect-comfy/tree/main/examples) are
single-file programs for the common tasks: generating an image, running saved workflows, building
one with `Graph`, sharing a server, MCP tools, your own CLI, drawing a workflow, and testing your
code against `FakeComfy`.

## License

MIT
