import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  ConfigProvider,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Record,
  Ref,
  Schema,
  Stdio,
  Stream,
  String
} from "effect"
import { CliError } from "effect/cli"
import { Base64 } from "effect/encoding"
import { FetchHttpClient, Headers } from "effect/http"
import { ChildProcessSpawner } from "effect/process"
import { RpcClient } from "effect/rpc"
import { TestClock, TestConsole } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfySchema } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { Theme, WorkflowView } from "effect-comfy/draw"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { ApiWorkflow, EditorWorkflow, PngMetadata } from "effect-comfy/workflow"
import * as Cli from "../src/Cli.ts"
import { NotCopied } from "../src/internal/clipboard.ts"
import { blanks, NotDrawn } from "../src/internal/drawImage.ts"
import { Unusable } from "../src/internal/unusable.ts"
import * as FakeClipboard from "./fakeClipboard.ts"
import { nodeServer } from "./nodeServer.ts"

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))
const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

// `comfy` with a client of its own.
const comfyWith = <E, R>(client: Layer.Layer<ComfyClient.ComfyClient, E, R>) =>
  Cli.run({
    version: "0.0.0",
    server: ({ host, maxPayload }) => nodeServer({ host, maxPayload }),
    client,
    logClient: client,
    connection: Layer.effect(ComfyConnection.ComfyConnection, Effect.die("comfy draw serves nothing"))
  })

// `comfy draw` with a ComfyUI to ask: the one each test provides.
const comfy = comfyWith(Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)))
const draw = (args: ReadonlyArray<string>) => comfy(["draw", ...args])

// And with one that is not there.
const lonely = comfyWith(ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:1") }))
const offline = (args: ReadonlyArray<string>) => lonely(["draw", ...args])

// And where it is wrong to ask one.
const alone = comfyWith(Layer.effect(ComfyClient.ComfyClient, Effect.die("comfy draw asked ComfyUI")))

/** Writes files in a temporary directory, which also takes the images. */
const writeFiles = Effect.fnUntraced(function* (files: Readonly<Record<string, unknown>>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()
  yield* Effect.forEach(
    Record.toEntries(files),
    ([name, content]) =>
      Predicate.isUint8Array(content)
        ? fs.writeFile(path.join(directory, name), content)
        : Effect.flatMap(Predicate.isString(content) ? Effect.succeed(content) : toJson(content), (text) =>
            fs.writeFileString(path.join(directory, name), text)
          ),
    { discard: true }
  )
  return (name: string) => path.join(directory, name)
})

const readText = (file: string) => Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(file))
const readBytes = (file: string) => Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFile(file))

const texts = (lines: ReadonlyArray<unknown>) => Array.filter(lines, (line) => Predicate.isString(line))
const stdout = Effect.map(TestConsole.logLines, (lines) => texts(lines))
// A size in which the text of the sample can be read, and so nothing is said of that.
const readable = ["--size", "og", "--scale", "1"]

const stderr = Effect.map(TestConsole.errorLines, (lines) => texts(lines))

// A picture that a workflow made, 64 by 48 pixels as far as its header says.
const header = Samples.pngChunk("IHDR", Uint8Array.from([0, 0, 0, 64, 0, 0, 0, 48, 8, 2, 0, 0, 0]))
const picture = Samples.png(header)

// As SaveImage writes it: with the graph and with what ComfyUI ran.
const savedBy = Effect.fnUntraced(function* (workflow: unknown, prompt: ApiWorkflow.ApiWorkflow) {
  return yield* PngMetadata.embed(picture, { workflow: yield* EditorWorkflow.decode(workflow), prompt })
})

// Two nodes that save images, under names that start alike.
const twoSavers = {
  nodes: [
    { id: 4, type: "SaveImage", widgets_values: ["ComfyUI"] },
    { id: 5, type: "SaveImage", widgets_values: ["ComfyUI"] }
  ],
  links: []
}

// The definition of a node that saves what it is given.
const saver = (input: Readonly<Record<string, unknown>>) => ({
  name: "Saver",
  python_module: "custom_nodes.savers",
  input: { required: { ...input, filename_prefix: ["STRING", { default: "ComfyUI" }] } },
  output: []
})

// In the API format, a node that saves images.
const saving = (inputs: Readonly<Record<string, unknown>>) => ({ "9": { class_type: "SaveImage", inputs } })

const output = (filename: string): ComfySchema.ImageRef => ({ filename, subfolder: "", type: "output" })

// A ComfyUI where one node of each job makes a film and two pictures, and the next fails.
const Halted = FakeComfy.layerClientWith({
  onPrompt: () =>
    Effect.succeed(
      FakeComfy.Outcome.cases.Fail.make({
        outputs: { "57:9": { images: [output("film.mp4"), output("large.png"), FakeComfy.outputImage] } },
        files: [{ file: output("large.png"), bytes: picture }],
        nodeId: "last",
        exceptionType: "OSError",
        message: "No space left on device"
      })
    )
})

// One where a loop's copy of a node, which the workflow does not have, gave the picture.
const Looped = FakeComfy.layerClientWith({
  onPrompt: () =>
    Effect.succeed(
      FakeComfy.Outcome.cases.Succeed.make({
        outputs: { "8.0.0.a": { images: [output("loop.png")] } },
        files: [{ file: output("loop.png"), bytes: picture }]
      })
    )
})

const envWith = <A, E, R>(fake: Layer.Layer<A, E, R>) =>
  Layer.mergeAll(
    fake,
    NodeServices.layer,
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor,
    TestConsole.layer
  )

const noteOf = (id: number, text: string) => ({ id, type: "Note", pos: [0, id * 300], widgets_values: [text] })

const isRefusal = Schema.is(Schema.Union([Unusable, NotDrawn]))

// What the command says of something it was given, when it cannot use it.
const refusal = <E, R>(command: Effect.Effect<void, E, R>) =>
  Effect.map(Effect.flip(command), (error) => (isRefusal(error) ? error[CliError.userMessage] : ""))

// A chunk of compressed text that is not compressed text.
const corrupt = (keyword: string) => Samples.pngChunk("zTXt", new TextEncoder().encode(`${keyword}\0\0no zlib`))

// The pictures on the nodes. The one behind the window is the second thing drawn,
// on a gradient that shows where it is see-through.
const pictures = (svg: string) =>
  Array.fromIterable(String.matchAll(svg, /<image [^>]*href="data:image\/png[^>]*data-mark="m(?!1")/g)).length

const hasPictureBehind = (svg: string) => /<image [^>]*data-mark="m1"/.test(svg)

// The workflow an SVG holds.
const heldBy = Effect.fnUntraced(function* (svg: string) {
  const held = Option.getOrThrow(String.match(svg, /<!\[CDATA\[(.*)\]\]>/))
  const { workflow } = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Struct({ workflow: Schema.Unknown }))
  )(held[1])
  return yield* EditorWorkflow.decode(workflow)
})

const hasRawControl = (text: string) => /[\p{Cc}\p{Bidi_Control}]/u.test(text)

const withConfig = (config: Readonly<Record<string, string>>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config))

// What it says of a flag's value that it does not take.
const wrongFlag = <E, R>(command: Effect.Effect<void, E, R>) =>
  Effect.map(Effect.flip(command), (error) =>
    CliError.isCliError(error) && Predicate.isTagged(error, "ShowHelp")
      ? Array.map(error.errors, (each) => each.message)
      : []
  )

layer(envWith(FakeComfy.layerClient), { buildPerTest: true })("comfy draw", (it) => {
  it.effect("draws a workflow with the definitions ComfyUI has, and prints the image's name", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      yield* draw([file("sampler.json"), "--out", file("out/sampler.png"), ...readable])
      assert.deepStrictEqual(yield* stdout, [file("out/sampler.png")])
      assert.deepStrictEqual(yield* stderr, [])
      const { workflow } = yield* PngMetadata.textChunks(yield* readBytes(file("out/sampler.png")))
      assert.deepStrictEqual(yield* parseJson(workflow), Samples.txt2imgEditor)
    })
  )

  it.effect("takes definitions from a file, and then asks no server", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor, "nodes.json": Samples.objectInfo })
      yield* alone(["draw", file("sampler.json"), "--out", file("a.svg"), "--object-info", file("nodes.json")])
      assert.deepStrictEqual(yield* stderr, [])
      assert.include(yield* readText(file("a.svg")), ">sampler_name<")
    })
  )

  it.effect("asks ComfyUI with the headers that say which of several to ask", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      const asked = yield* Ref.make(Option.none<string>())
      const routed = comfyWith(
        Layer.effect(
          ComfyClient.ComfyClient,
          Effect.gen(function* () {
            const headers = yield* RpcClient.CurrentHeaders
            yield* Ref.set(asked, Headers.get(headers, "x-comfy-backend"))
            return client
          })
        )
      )
      const workflow = yield* EditorWorkflow.decode(Samples.txt2imgEditor)
      yield* client("SaveWorkflow", { path: ComfySchema.WorkflowPath.make("sampler.json"), workflow })
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor, "nodes.json": Samples.objectInfo })
      for (const args of [[file("sampler.json")], ["saved:sampler.json", "--object-info", file("nodes.json")]]) {
        yield* Ref.set(asked, Option.none())
        yield* routed(["draw", ...args, "--out", file("a.svg"), "--backend", "gpu-1"]).pipe(
          withConfig({ COMFY_HOST_URL: "ws://comfy.test/rpc" })
        )
        assert.deepStrictEqual(yield* Ref.get(asked), Option.some("gpu-1"))
      }
    })
  )

  it.effect("draws what the file says when it finds no definitions, and tells which it lacks", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      yield* offline([file("sampler.json"), "--out", file("a.svg")])
      const [unreachable, lacking] = yield* stderr
      assert.include(unreachable, "ComfyUI could not be reached")
      assert.match(lacking ?? "", /without their names, for lack of the definition of KSampler, .* pass --object-info/)
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">156680208700286<")
      assert.notInclude(svg, ">sampler_name<")
    })
  )

  it.effect("tells which nodes saved other values than their definitions have widgets for", () =>
    Effect.gen(function* () {
      const Scripted = {
        name: "Scripted",
        python_module: "custom_nodes.scripted",
        input: { required: { steps: ["INT", { default: 20 }] } },
        output: []
      }
      const file = yield* writeFiles({
        "scripted.json": { nodes: [{ id: 1, type: "Scripted", widgets_values: [30, "fast"] }], links: [] },
        "nodes.json": { Scripted }
      })
      yield* offline([file("scripted.json"), "--out", file("a.svg"), "--object-info", file("nodes.json")])
      const [guess, ...rest] = yield* stderr
      assert.match(guess ?? "", /^The widgets of Scripted are a guess: the workflow saved other values/)
      assert.deepStrictEqual(rest, [])
      assert.include(yield* readText(file("a.svg")), ">fast<")
    })
  )

  it.effect("lays out a workflow in the API format, for which it needs the definitions", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "prompt.json": Samples.txt2img })
      yield* draw([file("prompt.json"), "--out", file("a.svg")])
      assert.include(yield* readText(file("a.svg")), ">Load Checkpoint<")
      assert.match(
        yield* refusal(offline([file("prompt.json"), "--out", file("b.svg")])),
        /prompt\.json: This is in the API format, .* Missing: .*KSampler.*pass --object-info/
      )
    })
  )

  it.effect("draws an overview when the size asked for leaves the text too small to read, and says so", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const { spawner } = yield* FakeClipboard.make({ osascript: 0 })
      const drawn = Effect.fnUntraced(function* (
        args: ReadonlyArray<string>,
        config: Readonly<Record<string, string>> = {}
      ) {
        const before = (yield* stderr).length
        yield* withConfig(config)(draw([file("sampler.json"), "--out", file("a.svg"), ...args])).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)
        )
        const svg = yield* readText(file("a.svg"))
        assert.strictEqual(String.includes(svg, ">sampler_name<"), !String.includes(svg, ">20 steps \u{b7} cfg 8<"))
        return { said: Array.drop(yield* stderr, before), isOverview: !String.includes(svg, ">sampler_name<") }
      })
      const small = ["--size", "480x300"]
      // Once, also for two images.
      const { isOverview, said } = yield* drawn([...small, "--copy"])
      assert.isTrue(isOverview)
      const [why, ...rest] = said
      assert.match(
        why ?? "",
        /^The text of the nodes would be about [2-6] pixels high at this size, .* --look nodes2 draws them whole\.$/
      )
      assert.deepStrictEqual(rest, ["The image is on the clipboard, with the workflow in it."])
      // A look that was asked for stays, and so do the places of the workflow, where tiles would be as small.
      const kept = [
        yield* drawn([...small, "--look", "nodes2"]),
        yield* drawn(small, { COMFY_DRAW_LOOK: "nodes2" }),
        yield* drawn([...small, "--layout", "saved"])
      ]
      assert.deepStrictEqual(
        Array.map(kept, (each) => each.isOverview),
        [false, false, false]
      )
      const [asked, set, saved] = Array.map(kept, (each) => Array.join(each.said, "\n"))
      assert.match(
        asked ?? "",
        /^The text of the nodes is about [2-6] pixels high at this size\. .*, --look overview draws/
      )
      assert.strictEqual(set, asked)
      assert.include(saved, "--layout tidy --look overview draws")
      assert.deepStrictEqual(yield* drawn([...small, "--look", "overview"]), { said: [], isOverview: true })
      // Without a size, the picture is as large as the nodes need.
      assert.deepStrictEqual(yield* drawn([]), { said: [], isOverview: false })
    })
  )

  it.effect("draws the nodes whole when tiles would be no larger, as in a workflow too large to lay out", () =>
    Effect.gen(function* () {
      const nodes = Array.makeBy(1001, (index) => ({
        id: index + 1,
        type: "VAEDecode",
        pos: [(index % 40) * 400, Math.floor(index / 40) * 200],
        size: [200, 60]
      }))
      const file = yield* writeFiles({ "large.json": { nodes, links: [] } })
      const sized = [file("large.json"), "--out", file("a.svg"), "--size", "og"]
      for (const args of [[], ["--look", "nodes2"], ["--layout", "saved"]]) {
        yield* draw([...sized, ...args])
      }
      const said =
        "The text of the nodes is about 1 pixel high at this size. --only and --subgraph draw a part of the workflow."
      assert.deepStrictEqual(yield* stderr, [said, said, said])
      // Tiles have only the sockets with a link.
      assert.include(yield* readText(file("a.svg")), ">samples<")
    })
  )

  it.effect("leaves out what the editor has no place for in the API format, and says what", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({
        "dated.json": saving({ filename_prefix: "%date:yyyy-MM-dd%/cat" }),
        "older.json": { ...Samples.txt2img, ...saving({ images: 5, filename_prefix: "cat", tiles: 4 }) }
      })
      // The editor has a place for this text, though it would fill in the date before it runs it.
      yield* draw([file("dated.json"), "--out", file("a.svg")])
      assert.deepStrictEqual(yield* stderr, [])
      assert.include(yield* readText(file("a.svg")), ">%date:yyyy-MM-dd%/cat<")
      yield* draw([file("older.json"), "--out", file("b.svg")])
      const [note, ...rest] = yield* stderr
      assert.deepStrictEqual(rest, [])
      const lines = String.split(note ?? "", "\n")
      assert.lengthOf(lines, 3)
      assert.match(lines[0] ?? "", /^The picture is without some of this workflow/)
      assert.match(lines[1] ?? "", /^Node 9 \(SaveImage\)'s images: it is a socket in the editor/)
      assert.match(lines[2] ?? "", /^Node 9 \(SaveImage\) sets "tiles", which it does not take/)
      const { links, nodes } = yield* heldBy(yield* readText(file("b.svg")))
      assert.deepStrictEqual([nodes.length, links?.length], [7, 8])
    })
  )

  it.effect("shows an image ComfyUI saved on the node that saved it", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "ComfyUI_00001_.png": yield* savedBy(Samples.txt2imgEditor, Samples.txt2img) })
      yield* draw([file("ComfyUI_00001_.png"), "--out", file("a.svg")])
      assert.deepStrictEqual(yield* stderr, [])
      const svg = yield* readText(file("a.svg"))
      assert.strictEqual(pictures(svg), 1)
      assert.include(svg, ">64 \u{D7} 48<")
    })
  )

  it.effect("asks which node saved an image when several may have, and takes the answer", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "ComfyUI_00001_.png": yield* savedBy(twoSavers, {}) })
      const image = file("ComfyUI_00001_.png")
      yield* draw([image, "--out", file("a.svg")])
      const [note] = yield* stderr
      assert.match(
        note ?? "",
        /^Left .*ComfyUI_00001_\.png out: nodes 4, 5 may have saved it\. Name one with --picture 4=/
      )
      assert.notInclude(yield* readText(file("a.svg")), "data:image/png")
      yield* draw([image, "--out", file("b.svg"), "--picture", `5=${image}`])
      assert.lengthOf(yield* stderr, 1)
      assert.include(yield* readText(file("b.svg")), "data:image/png")
    })
  )

  it.effect("finds the node that saved an image by what it takes and calls its files", () =>
    Effect.gen(function* () {
      const linked = { name: "filename_prefix", type: "STRING", link: 1, widget: { name: "filename_prefix" } }
      const file = yield* writeFiles({
        "nodes.json": {
          ...Samples.objectInfo,
          SaveText: saver({ text: ["STRING", { forceInput: true }] }),
          SaveWebP: saver({ images: ["IMAGE"], quality: ["INT", { default: 90 }] })
        },
        "savers.json": {
          nodes: [
            { id: 4, type: "SaveText", widgets_values: ["ComfyUI"] },
            { id: 5, type: "SaveWebP", widgets_values: [80, "ComfyUI"] },
            { id: 6, type: "SaveImage", inputs: [linked], widgets_values: ["ComfyUI"] },
            { id: 7, type: "Names", outputs: [{ name: "STRING", type: "STRING", links: [1] }] }
          ],
          links: [[1, 7, 0, 6, 0, "STRING"]]
        },
        "ComfyUI_00001_.png": picture
      })
      const shown = ["--out", file("a.svg"), "--picture", file("ComfyUI_00001_.png")]
      yield* alone(["draw", file("savers.json"), "--object-info", file("nodes.json"), "--only", "5", ...shown])
      assert.strictEqual(pictures(yield* readText(file("a.svg"))), 1)
      yield* alone(["draw", file("savers.json"), "--object-info", file("nodes.json"), ...shown])
      assert.strictEqual(pictures(yield* readText(file("a.svg"))), 1)
    })
  )

  it.effect("knows ComfyUI's own node that saves images without its definition", () =>
    Effect.gen(function* () {
      const inputs = [{ name: "images", type: "IMAGE", link: null }]
      const nodes = [
        { id: 4, type: "SaveImage", inputs, widgets_values: ["ComfyUI"] },
        { id: 5, type: "SaveWebP", inputs, widgets_values: [80, "ComfyUI"] }
      ]
      const file = yield* writeFiles({
        "savers.json": { nodes, links: [] },
        "nodes.json": {},
        "ComfyUI_00001_.png": picture
      })
      const shown = ["--out", file("a.svg"), "--picture", file("ComfyUI_00001_.png")]
      yield* alone(["draw", file("savers.json"), "--object-info", file("nodes.json"), ...shown])
      const [, own = "", other = ""] = String.split(yield* readText(file("a.svg")), />Save(?:Image|WebP)</)
      assert.deepStrictEqual([pictures(own), pictures(other)], [1, 0])
    })
  )

  it.effect("shows a picture on the node named with it, or on the one that saved it", () =>
    Effect.gen(function* () {
      const nodes = [
        { id: 4, type: "SaveImage", widgets_values: ["ComfyUI"] },
        { id: "save", type: "SaveImage", widgets_values: ["seed"] }
      ]
      const file = yield* writeFiles({ "savers.json": { nodes, links: [] }, "seed=5.png": picture })
      const image = file("seed=5.png")
      const shownOn = Effect.fnUntraced(function* (given: string) {
        yield* draw([file("savers.json"), "--out", file("a.svg"), "--bare", "--ids", "--picture", given])
        const [, first = "", second = ""] = String.split(yield* readText(file("a.svg")), ">Save Image<")
        return [pictures(first), pictures(second)]
      })
      assert.deepStrictEqual(yield* shownOn(`4=${image}`), [1, 0])
      assert.deepStrictEqual(yield* shownOn(`save=${image}`), [0, 1])
      assert.deepStrictEqual(yield* shownOn(image), [0, 1])
      assert.deepStrictEqual(yield* stderr, [])
      // The name of a file in this folder, with a `=` in it.
      assert.match(yield* refusal(shownOn("seed=6.png")), /^comfy: seed=6\.png: There is no such file$/)
    })
  )

  it.effect("reads an image's workflow although another text in it cannot be read", () =>
    Effect.gen(function* () {
      const saved = Samples.png(
        header,
        Samples.pngText("prompt", yield* toJson(Samples.txt2img)),
        Samples.pngText("workflow", yield* toJson(Samples.txt2imgEditor)),
        corrupt("notes")
      )
      const file = yield* writeFiles({ "ComfyUI_00001_.png": saved })
      yield* draw([file("ComfyUI_00001_.png"), "--out", file("a.svg")])
      assert.strictEqual(pictures(yield* readText(file("a.svg"))), 1)
      yield* comfy(["convert", file("ComfyUI_00001_.png")])
      assert.deepStrictEqual(yield* parseJson((yield* stdout)[1]), Samples.txt2img)
    })
  )

  it.effect("writes an SVG to any name that ends in .svg", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      for (const name of [".svg", "a.SVG", "a.png.svg"]) {
        yield* draw([file("sampler.json"), "--out", file(name), "--bare", "--no-embed"])
        assert.isTrue(String.startsWith(yield* readText(file(name)), "<svg "))
      }
    })
  )

  it.effect("draws in the look, the theme and the size asked for, with the words given", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({
        "sampler.json": Samples.txt2imgEditor,
        "mine.json": { id: "mine", name: "Mine", colors: { litegraph_base: { NODE_DEFAULT_BGCOLOR: "#123456" } } }
      })
      const looks = ["--look", "classic", "--theme", file("mine.json"), "--size", "og"]
      const words = ["--title", "My sampler", "--caption", "by me", "--backdrop", "#abcdef, #fedcba"]
      yield* draw([file("sampler.json"), "--out", file("a.svg"), ...looks, ...words])
      const svg = yield* readText(file("a.svg"))
      for (const part of ['width="1200"', 'height="630"', ">My sampler<", ">by me<", "#123456", "#abcdef", "#fedcba"]) {
        assert.include(svg, part)
      }
      yield* draw([file("sampler.json"), "--out", file("b.svg"), "--bare", "--no-embed"])
      const bare = yield* readText(file("b.svg"))
      assert.notInclude(bare, ">sampler<")
      assert.notInclude(bare, "CDATA")
    })
  )

  it.effect("puts the picture that a workflow made behind the window, unless asked for another backdrop", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const drawn = Effect.fnUntraced(function* (...args: ReadonlyArray<string>) {
        yield* draw([file("sampler.json"), "--out", file("a.svg"), ...args])
        return yield* readText(file("a.svg"))
      })
      yield* draw([file("sampler.json"), "--out", file("cat.png"), ...readable])
      const shown = ["--picture", `9=${file("cat.png")}`]
      assert.isTrue(hasPictureBehind(yield* drawn(...shown)))
      assert.isFalse(hasPictureBehind(yield* drawn()))
      for (const name of ["aurora", "gradient", "dots", "blueprint", "none", "aurora:#abcdef,#fedcba"]) {
        const svg = yield* drawn(...shown, "--backdrop", name)
        assert.deepStrictEqual([hasPictureBehind(svg), pictures(svg)], [false, 1])
      }
      assert.include(yield* drawn("--backdrop", "aurora:#abcdef,#fedcba"), "#fedcba")
    })
  )

  it.effect("draws some of the nodes, and keeps no more than those in the image", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      yield* draw([file("sampler.json"), "--out", file("a.svg"), "--only", "3", "--only", "positive"])
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">KSampler<")
      assert.include(svg, ">Positive<")
      assert.notInclude(svg, "Negative")
      const { links, nodes } = yield* heldBy(svg)
      assert.deepStrictEqual(
        Array.map(nodes, ({ id }) => id),
        [3, 6]
      )
      assert.deepStrictEqual(links, [[2, 6, 0, 3, 1, "CONDITIONING"]])
    })
  )

  it.effect("draws what is in a subgraph, by its title or by the path of ids to it", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "photo.json": Samples.subgraphEditor, "nested.json": Samples.nestedEditor })
      yield* draw([file("photo.json"), "--out", file("a.svg"), "--subgraph", "Scale"])
      const inside = yield* readText(file("a.svg"))
      assert.include(inside, ">Upscale Image By<")
      assert.include(inside, ">photo \u{203a} Scale<")
      assert.notInclude(inside, ">Save Image<")
      // The file has that subgraph and nothing around it either.
      assert.deepStrictEqual(
        Array.map((yield* heldBy(inside)).nodes, ({ id }) => id),
        [2]
      )
      yield* draw([file("nested.json"), "--out", file("b.svg"), "--only", "5", "--subgraph", "5:7", "--ids"])
      const nested = yield* readText(file("b.svg"))
      assert.include(nested, ">#2<")
      assert.deepStrictEqual(
        Array.map((yield* heldBy(nested)).nodes, ({ id }) => id),
        [7]
      )
    })
  )

  it.effect("points at nodes, by fading the others and by showing ids", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      yield* draw([file("sampler.json"), "--out", file("a.svg"), "--highlight", "Positive"])
      const faded = yield* readText(file("a.svg"))
      assert.include(faded, 'opacity="0.35"')
      assert.notInclude(faded, ">#6<")
      yield* draw([file("sampler.json"), "--out", file("b.svg"), "--ids"])
      const numbered = yield* readText(file("b.svg"))
      assert.notInclude(numbered, 'opacity="0.35"')
      for (const id of [3, 4, 5, 6, 7, 8, 9]) {
        assert.include(numbered, `>#${id}<`)
      }
    })
  )

  it.effect("lays the workflow out anew, or as asked", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const drawn = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
        yield* draw([file("sampler.json"), "--out", file("a.svg"), ...args])
        return yield* readText(file("a.svg"))
      })
      const unasked = yield* drawn([])
      const [tidy, saved, ...others] = yield* Effect.forEach(["tidy", "saved", "steps", "rows", "cards"], (layout) =>
        drawn(["--layout", layout])
      )
      assert.strictEqual(unasked, tidy)
      assert.strictEqual(Array.dedupe([tidy, saved, ...others]).length, 5)
      assert.strictEqual(yield* withConfig({ COMFY_DRAW_LAYOUT: "saved" })(drawn([])), saved)
    })
  )

  it.effect("keeps the author's layout in an image that has another", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      yield* draw([file("sampler.json"), "--out", file("a.png"), "--scale", "0.5"])
      const kept = Option.getOrThrow(yield* PngMetadata.text(yield* readBytes(file("a.png")), "workflow"))
      assert.deepStrictEqual(yield* parseJson(kept), Samples.txt2imgEditor)
    })
  )

  it.effect("leaves the notes out of a new layout, and says so, unless they are asked for", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({
        "one.json": { nodes: [{ id: 1, type: "Sampler" }, noteOf(2, "Try thirty")], links: [] },
        "two.json": { nodes: [{ id: 1, type: "Sampler" }, noteOf(2, "Try thirty"), noteOf(3, "Or forty")], links: [] },
        "notes.json": { nodes: [noteOf(2, "Try thirty")], links: [] }
      })
      const shows = Effect.fnUntraced(function* (name: string, args: ReadonlyArray<string>) {
        yield* draw([file(name), "--out", file("a.svg"), ...args])
        return String.includes(yield* readText(file("a.svg")), ">Try thirty<")
      })
      assert.isFalse(yield* shows("one.json", []))
      assert.isFalse(yield* shows("two.json", ["--highlight", "1"]))
      assert.deepStrictEqual(
        Array.filter(yield* stderr, (line) => String.includes(line, "note")),
        [
          "The picture does not show the workflow's note. Show it with --notes. The workflow in the file still has it, unless you pass --no-embed.",
          "The picture does not show the workflow's 2 notes. Show them with --notes. The workflow in the file still has them, unless you pass --no-embed."
        ]
      )
      for (const args of [["--notes"], ["--layout", "saved"], ["--only", "2"], ["--highlight", "2"]]) {
        assert.isTrue(yield* shows("one.json", args), Array.join(args, " "))
      }
      assert.isTrue(yield* shows("notes.json", []))
    })
  )

  it.effect("warns of a key that a node shows, and has none as what a node is about", () =>
    Effect.gen(function* () {
      const node = {
        id: 7,
        type: "AskModel",
        inputs: Array.map(["api_key", "name"], (name) => ({ name, type: "STRING", widget: { name }, link: null })),
        widgets_values: ["sk-12345", "Ann"]
      }
      const file = yield* writeFiles({ "ask.json": { nodes: [node] } })
      yield* draw([file("ask.json"), "--out", file("a.svg"), "--look", "overview", "--no-embed"])
      assert.include(yield* stderr, "Node 7 has a value for api_key. Look whether it is a key before you share this.")
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">Ann<")
      assert.notInclude(svg, "sk-12345")
    })
  )

  it.effect("warns of a key inside a subgraph when the file has it", () =>
    Effect.gen(function* () {
      const ask = { id: 5, type: "AskModel", inputs: [{ name: "api_key", widget: { name: "api_key" } }] }
      const inner = { id: "inner", name: "Inner", nodes: [{ ...ask, widgets_values: ["sk-12345"] }], links: [] }
      const outer = { id: "outer", name: "Outer", nodes: [{ id: 3, type: "inner" }], links: [] }
      const file = yield* writeFiles({
        "deep.json": { nodes: [{ id: 12, type: "outer" }], definitions: { subgraphs: [outer, inner] } }
      })
      const warned = Effect.map(stderr, (lines) => Array.filter(lines, (line) => String.includes(line, "api_key")))
      const told = "Node 12:3:5 has a value for api_key. Look whether it is a key before you share this."
      yield* draw([file("deep.json"), "--out", file("a.svg"), "--no-embed"])
      assert.deepStrictEqual(yield* warned, [])
      yield* draw([file("deep.json"), "--out", file("a.svg")])
      assert.deepStrictEqual(yield* warned, [told])
      yield* draw([file("deep.json"), "--out", file("a.svg"), "--subgraph", "12:3"])
      assert.deepStrictEqual(yield* warned, [told, told])
      yield* draw([file("deep.json"), "--out", file("a.svg"), "--subgraph", "12:3", "--no-embed"])
      assert.deepStrictEqual(yield* warned, [told, told, told])
    })
  )

  it.effect("warns of a key that a drawn node holds for one that is not drawn", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({
        "held.json": {
          nodes: [
            { id: 2, type: "PrimitiveNode", outputs: [{ name: "STRING", links: [1] }], widgets_values: ["sk-12345"] },
            { id: 7, type: "AskModel", inputs: [{ name: "api_key", widget: { name: "api_key" }, link: 1 }] },
            {
              id: 8,
              type: "AskModel",
              inputs: [{ name: "token", widget: { name: "token" } }],
              widgets_values: ["sk-6"]
            }
          ],
          links: [[1, 2, 0, 7, 0, "STRING"]]
        }
      })
      const told = "Node 2 has a value for value. Look whether it is a key before you share this."
      const warned = Effect.map(stderr, (lines) => Array.filter(lines, (line) => String.includes(line, "is a key")))
      yield* draw([file("held.json"), "--out", file("a.svg"), "--only", "2", "--look", "overview"])
      assert.deepStrictEqual(yield* warned, [told])
      assert.notInclude(yield* readText(file("a.svg")), ">sk-12345<")
      yield* draw([file("held.json"), "--out", file("a.svg"), "--only", "2", "--no-embed"])
      assert.deepStrictEqual(yield* warned, [told, told])
    })
  )

  it.effect("draws the nodes alone, and a PNG as many times its size as asked", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const sizeOf = (name: string) =>
        Effect.map(readBytes(file(name)), (bytes) => {
          const { height, width } = Option.getOrThrow(WorkflowView.picture(bytes))
          return [width, height]
        })
      yield* draw([file("sampler.json"), "--out", file("a.png"), "--transparent", "--scale", "0.5"])
      yield* draw([file("sampler.json"), "--out", file("b.png"), "--transparent", "--scale", "1"])
      const [width = 0, height = 0] = yield* sizeOf("a.png")
      const [wide = 0, high = 0] = yield* sizeOf("b.png")
      // Half of an odd size is a whole number of pixels too.
      assert.closeTo(wide, 2 * width, 1)
      assert.closeTo(high, 2 * height, 1)
      assert.isAbove(height, 0)
      yield* draw([file("sampler.json"), "--out", file("a.svg"), "--transparent"])
      yield* draw([file("sampler.json"), "--out", file("b.svg"), "--bare"])
      assert.notInclude(yield* readText(file("a.svg")), Theme.dark.canvas)
      assert.include(yield* readText(file("b.svg")), Theme.dark.canvas)
    })
  )

  it.effect("takes what a flag does not say from the settings, and the flag before them", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const settings = withConfig({
        COMFY_DRAW_LOOK: "classic",
        COMFY_DRAW_THEME: "light",
        COMFY_DRAW_SIZE: "og",
        COMFY_DRAW_CAPTION: "by me",
        COMFY_DRAW_BACKDROP: "#abcdef",
        COMFY_DRAW_PADDING: "20"
      })
      const looks = ["--look", "classic", "--theme", "light", "--size", "og", "--caption", "by me"]
      const drawn = Effect.fnUntraced(function* (name: string, args: ReadonlyArray<string>, set: typeof settings) {
        yield* set(draw([file("sampler.json"), "--out", file(name), ...args]))
        return yield* readText(file(name))
      })
      const asked = yield* drawn("a.svg", [...looks, "--backdrop", "#abcdef", "--padding", "20"], withConfig({}))
      assert.strictEqual(yield* drawn("b.svg", [], settings), asked)
      const other = yield* drawn("c.svg", ["--caption", "by them", "--size", "square"], settings)
      assert.include(other, ">by them<")
      assert.include(other, 'width="1080" height="1080"')
      const wrong = withConfig({ COMFY_DRAW_SIZE: "big" })(draw([file("sampler.json"), "--out", file("d.svg")]))
      assert.match(Array.join(yield* wrongFlag(wrong), ""), /--size: "big"\. Expected: og, square, /)
    })
  )

  it.effect("sets what its own typefaces lack in the font given, or in that of the settings", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({
        "note.json": { nodes: [noteOf(1, "\u{732b}")], links: [] },
        "arabic.json": { nodes: [noteOf(1, "\u{642}\u{637}")], links: [] },
        "font.ttf": "not a font"
      })
      const note = [file("note.json"), "--out", file("a.png"), "--size", "480x300"]
      const says = /font\.ttf is not a TrueType or OpenType font/
      assert.match(yield* refusal(draw([...note, "--font", file("font.ttf")])), says)
      assert.match(yield* refusal(withConfig({ COMFY_DRAW_FONT: file("font.ttf") })(draw(note))), says)
      const missing = /^comfy: .*gone\.ttf: There is no such file$/
      assert.match(yield* refusal(draw([...note, "--font", file("gone.ttf")])), missing)
      assert.match(yield* refusal(withConfig({ COMFY_DRAW_FONT: file("gone.ttf") })(draw(note))), missing)
      const arabic = [file("arabic.json"), "--out", file("b.png"), "--size", "480x300"]
      assert.match(yield* refusal(draw([...arabic, "--font", file("font.ttf")])), says)
      yield* draw(arabic)
      assert.include(
        yield* stderr,
        `${blanks.other} Pass a font file with --font that has it and the picture's other scripts.`
      )
    })
  )

  it.effect("says what a flag takes when it is given something else", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const backdrops = 'picture, aurora, gradient, dots, blueprint, none, or one or more colors as "#b39ddb,#64b5f6"'
      for (const [flag, value, expected] of [
        ["--out", "/a.gif", "a file name that ends in .png or .svg"],
        ["--size", "1200", "og, square, landscape, vertical, slide, or pixels as 1200x630"],
        ["--scale", "0", "a number above 0"],
        ["--backdrop", "#fff,blue", backdrops],
        ["--backdrop", "toString", backdrops],
        ["--padding", "-1", "a number, 0 or more"],
        ["--look", "nodes3", '"nodes2" | "classic" | "overview"'],
        ["--layout", "neat", '"tidy" | "steps" | "rows" | "cards" | "saved"']
      ] as const) {
        assert.deepStrictEqual(yield* wrongFlag(draw([file("sampler.json"), flag, value])), [
          `Invalid value for flag ${flag}: "${value}". Expected: ${expected}`
        ])
      }
    })
  )

  it.effect.each(["osascript", "wl-copy", "xclip"])("copies the image with %s, and writes no file", (program) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const { copies, spawner } = yield* FakeClipboard.make({ [program]: 0 })
      yield* draw([file("sampler.json"), "--copy", ...readable]).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)
      )
      const [copy, ...others] = yield* copies
      assert.strictEqual(copy?.program, program)
      assert.strictEqual(copy?.detached, false)
      assert.deepStrictEqual(others, [])
      const { workflow } = yield* PngMetadata.textChunks(copy?.png ?? new Uint8Array())
      assert.deepStrictEqual(yield* parseJson(workflow), Samples.txt2imgEditor)
      assert.deepStrictEqual(yield* stdout, [])
      assert.deepStrictEqual(yield* stderr, ["The image is on the clipboard, with the workflow in it."])
      assert.isFalse(yield* fs.exists("sampler.workflow.png"))
    })
  )

  it.effect("copies with the next program when one fails, and writes the file asked for too", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const { copies, spawner } = yield* FakeClipboard.make({ "wl-copy": 1, xclip: 0 })
      yield* draw([file("sampler.json"), "--copy", "--out", file("a.svg"), ...readable]).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)
      )
      assert.deepStrictEqual(
        Array.map(yield* copies, ({ program }) => program),
        ["wl-copy", "xclip"]
      )
      assert.deepStrictEqual(yield* stdout, [file("a.svg")])
      assert.include(yield* readText(file("a.svg")), ">KSampler<")
    })
  )

  it.effect("says what it takes to copy when there is no program that can", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const { spawner } = yield* FakeClipboard.make({ xclip: 1 })
      const error = yield* draw([file("sampler.json"), "--copy", ...readable]).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.flip
      )
      assert.instanceOf(error, NotCopied)
      const [said, ...rest] = yield* stderr
      assert.match(said ?? "", /comfy: the image was not copied\. .* with --out instead/)
      assert.deepStrictEqual(rest, [])
    })
  )

  it.effect("moves on when a clipboard program hangs, and fails with NotCopied if none finishes", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const first = yield* FakeClipboard.make({ "wl-copy": "hang", xclip: 0 })
      const fallback = yield* Effect.forkChild(
        draw([file("sampler.json"), "--copy", ...readable]).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, first.spawner)
        )
      )
      yield* first.hung
      yield* TestClock.adjust("10 seconds")
      yield* Fiber.join(fallback)
      assert.deepStrictEqual(
        Array.map(yield* first.copies, ({ program }) => program),
        ["wl-copy", "xclip"]
      )
      const second = yield* FakeClipboard.make({ "wl-copy": "hang" })
      const failing = yield* Effect.forkChild(
        draw([file("sampler.json"), "--copy", ...readable]).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, second.spawner),
          Effect.flip
        )
      )
      yield* second.hung
      yield* TestClock.adjust("10 seconds")
      assert.instanceOf(yield* Fiber.join(failing), NotCopied)
    })
  )

  it.effect("says in one line what it cannot use and why, and draws nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* writeFiles({
        "sampler.json": Samples.txt2imgEditor,
        "broken.json": "{",
        "plain.png": picture,
        "made.png": yield* savedBy(Samples.txt2imgEditor, Samples.txt2img),
        "photo.jpg": Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
        "notes.txt": "not a picture",
        "corrupt.png": Samples.png(header, corrupt("workflow")),
        "twice.json": {
          nodes: [
            { id: 1, type: "scale", title: "Scale" },
            { id: 2, type: "scale", title: "Scale" }
          ],
          links: [],
          definitions: { subgraphs: [{ id: "scale", name: "Scale", nodes: [], links: [] }] }
        }
      })
      yield* fs.makeDirectory(file("mine"))
      yield* Effect.acquireRelease(fs.chmod(file("mine"), 0o555), () => Effect.orDie(fs.chmod(file("mine"), 0o755)))
      const out = ["--out", file("a.svg")]
      const cases: ReadonlyArray<readonly [args: ReadonlyArray<string>, says: RegExp]> = [
        [[file("missing.json"), ...out], /^comfy: .*missing\.json: There is no such file$/],
        [[file("mine"), ...out], /^comfy: .*mine: This is not a file$/],
        [[file("corrupt.png"), ...out], /corrupt\.png: The PNG's zTXt chunk "workflow" cannot be read: /],
        [[file("sampler.json"), "--out", file("mine/a.svg")], /^comfy: .*mine\/a\.svg: Permission denied$/],
        [[file("sampler.json"), "--out", file("mine/new/a.svg")], /mine\/new\/a\.svg: Permission denied$/],
        [[file("made.png"), "--out", file("made.png")], /made\.png: This is the file it is made from/],
        [[file("broken.json"), ...out], /broken\.json: /],
        [[file("plain.png"), ...out], /plain\.png: This PNG holds no workflow/],
        [[file("photo.jpg"), ...out], /photo\.jpg: This is neither JSON nor a PNG/],
        [["saved:../secrets.json", ...out], /^comfy: saved:\.\.\/secrets\.json: /],
        [["gallery:default", ...out], /gallery:default: Workflows of the gallery cannot be drawn from there/],
        [
          [file("sampler.json"), ...out, "--only", "KSampeler"],
          /names no node or group here\. Did you mean "KSampler"/
        ],
        [[file("sampler.json"), ...out, "--highlight", "99"], /sampler\.json: "99" names no node or group here/],
        [[file("sampler.json"), ...out, "--subgraph", "3"], /sampler\.json: "3" names no subgraph here/],
        [[file("twice.json"), ...out, "--subgraph", "Scale"], /twice\.json: "Scale" could mean 1 or 2\. Use one of/],
        [[file("sampler.json"), ...out, "--theme", file("sampler.json")], /sampler\.json: This is not a ComfyUI theme/],
        [[file("sampler.json"), ...out, "--theme", "drak"], /drak: There is no such file/],
        [[file("sampler.json"), ...out, "--picture", file("notes.txt")], /notes\.txt: This is not a PNG, JPEG, GIF/],
        [
          [file("sampler.json"), ...out, "--picture", `99=${file("plain.png")}`],
          /plain\.png: The drawing has no node 99/
        ]
      ]
      for (const [args, says] of cases) {
        assert.match(yield* refusal(draw(args)), says)
      }
      assert.deepStrictEqual(yield* stdout, [])
      assert.isFalse(yield* fs.exists(file("a.svg")))
    })
  )

  it.effect("draws a workflow on stdin", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({})
      const typed = new TextEncoder().encode(yield* toJson(Samples.txt2imgEditor))
      yield* draw(["-", "--out", file("a.svg")]).pipe(
        Effect.provideServiceEffect(
          Stdio.Stdio,
          Effect.map(Stdio.Stdio, (stdio) => ({ ...stdio, stdin: Stream.make(typed.slice(0, 99), typed.slice(99)) }))
        )
      )
      assert.include(yield* readText(file("a.svg")), ">sampler_name<")
    })
  )

  it.effect("draws a workflow saved in ComfyUI, with the picture its LoadImage has", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      const { filename } = yield* client("UploadImage", { image: picture, filename: "photo.png" })
      yield* client("SaveWorkflow", {
        path: ComfySchema.WorkflowPath.make("portraits/photo.json"),
        workflow: yield* EditorWorkflow.decode({
          nodes: [{ id: 7, type: "LoadImage", widgets_values: [filename, "image"] }],
          links: []
        })
      })
      const file = yield* writeFiles({})
      yield* draw(["saved:portraits/photo.json", "--out", file("a.svg")])
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">photo<")
      assert.strictEqual(pictures(svg), 1)
      assert.include(svg, ">64 \u{D7} 48<")
    })
  )

  it.effect("shows the picture that a node loads by the widget that takes one", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      const { filename } = yield* client("UploadImage", { image: picture, filename: "photo.png" })
      yield* client("SaveWorkflow", {
        path: ComfySchema.WorkflowPath.make("masked.json"),
        workflow: yield* EditorWorkflow.decode({
          nodes: [{ id: 7, type: "LoadMasked", widgets_values: ["alpha", filename, "image"] }],
          links: []
        })
      })
      const LoadMasked = {
        name: "LoadMasked",
        input: { required: { channel: [["alpha", "red"]], image: [[filename], { image_upload: true }] } },
        output: ["IMAGE"]
      }
      const file = yield* writeFiles({ "nodes.json": { LoadMasked } })
      yield* draw(["saved:masked.json", "--out", file("a.svg"), "--object-info", file("nodes.json")])
      assert.strictEqual(pictures(yield* readText(file("a.svg"))), 1)
    })
  )

  it.effect("draws a job as it was in the editor, with the pictures it made", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      const events = yield* Stream.runCollect(
        client("Run", {
          workflow: Samples.txt2img,
          extraData: { extra_pnginfo: { workflow: Samples.txt2imgEditor } }
        })
      )
      const { promptId } = Option.getOrThrow(Array.head(events))
      const file = yield* writeFiles({})
      yield* draw([`job:${promptId}`, "--out", file("a.svg")])
      yield* draw(["job:last", "--out", file("b.svg")])
      assert.deepStrictEqual(yield* stderr, [])
      const svg = yield* readText(file("a.svg"))
      assert.strictEqual(pictures(svg), 1)
      assert.strictEqual(yield* readText(file("b.svg")), svg)
      assert.deepStrictEqual(yield* heldBy(svg), Samples.txt2imgEditor)
    })
  )

  it.effect("marks the node a job stopped at", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      yield* client("Run", {
        workflow: { "3": { class_type: "Fails", inputs: {} } },
        extraData: { extra_pnginfo: { workflow: { nodes: [{ id: 3, type: "Fails" }], links: [] } } }
      }).pipe(Stream.runDrain, Effect.flip)
      const file = yield* writeFiles({})
      yield* draw(["job:last", "--out", file("a.svg")])
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">Fails<")
      assert.include(svg, ">Error<")
    })
  )

  it.effect("lays out a job that was queued without the editor's graph", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      yield* Stream.runDrain(client("Run", { workflow: Samples.txt2img }))
      const file = yield* writeFiles({})
      yield* draw(["job:last", "--out", file("a.svg")])
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">Load Checkpoint<")
      assert.strictEqual(pictures(svg), 1)
    })
  )

  it.effect("prints what ComfyUI says of a job or a workflow it does not have", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({})
      const out = ["--out", file("a.svg")]
      assert.match(yield* refusal(draw(["job:last", ...out])), /^comfy: job:last: ComfyUI has run no job/)
      for (const [reference, tag] of [
        ["job:00000000-0000-4000-8000-000000000000", "PromptNotFound"],
        ["saved:missing.json", "WorkflowNotFound"]
      ] as const) {
        assert.instanceOf(yield* Effect.flip(draw([reference, ...out])), RpcCli.ProcedureFailed)
        assert.include(Option.getOrThrow(Array.last(yield* stderr)), `"_tag": "${tag}"`)
      }
    })
  )

  it.effect("makes images that the other commands read their workflow from", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      yield* draw([file("sampler.json"), "--out", file("a.png"), ...readable])
      yield* comfy(["convert", file("sampler.json")])
      yield* comfy(["convert", file("a.png")])
      const [, fromFile, fromImage] = yield* stdout
      assert.strictEqual(fromImage, fromFile)
      // The drawing is of the workflow, not of what the workflow made.
      yield* draw([file("a.png"), "--out", file("b.svg")])
      assert.strictEqual(pictures(yield* readText(file("b.svg"))), 0)
    })
  )

  it.effect("escapes terminal control and invisible characters from untrusted workflows in stderr and errors", () =>
    Effect.gen(function* () {
      const evil = "\x1b[31mRED\x1b]52;c;ZWFzdGVy\x07\x9b2J\r\n\u{202e}spoof"
      const file = yield* writeFiles({
        "guessed.json": {
          nodes: [
            {
              id: 1,
              type: `Class${evil}`,
              title: "Prompt_012345678901234567890\x1b[31m\n\u{202e}",
              widgets_values: ["x"]
            },
            { id: `id${evil}`, type: "SaveImage", widgets_values: ["ComfyUI"] },
            { id: "save2", type: "SaveImage", widgets_values: ["ComfyUI"] }
          ],
          links: []
        },
        "api-lost.json": {
          [`node${evil}`]: { class_type: "SaveImage", inputs: { images: 5, [`bad${evil}`]: 1 } }
        },
        "api-missing.json": {
          "1": { class_type: `Missing${evil}`, inputs: {} }
        },
        "ComfyUI_00001_.png": picture
      })
      // Guessed class name warning + ambiguous SaveImage node id warning.
      yield* draw([file("guessed.json"), "--out", file("a.svg"), "--picture", file("ComfyUI_00001_.png")])
      // API lost inputs warning (note intentional newline separates lines, each line has no raw controls).
      yield* draw([file("api-lost.json"), "--out", file("b.svg")])
      const warnings = yield* stderr
      assert.isAtLeast(warnings.length, 3)
      for (const message of warnings) {
        for (const line of String.split(message, "\n")) {
          assert.isFalse(hasRawControl(line), `raw control in stderr line: ${line}`)
        }
      }
      assert.include(warnings[0], "\\u001B[31mRED")
      assert.include(warnings[0], "\\u202Espoof")
      assert.include(warnings[1], "\\u001B[31mRED")
      assert.include(warnings[2], "\\u001B[31mRED")
      // Missing API class error + UnknownName suggestion containing untrusted node title.
      const missingErr = yield* refusal(draw([file("api-missing.json"), "--out", file("c.svg")]))
      const titleErr = yield* refusal(
        draw([file("guessed.json"), "--out", file("d.svg"), "--only", "Prompt_012345678901234567890"])
      )
      for (const message of [missingErr, titleErr]) {
        assert.isFalse(hasRawControl(message), `raw control in error: ${message}`)
        assert.include(message, "\\u001B[31m")
        assert.include(message, "\\u202E")
      }
      assert.include(titleErr, "\\u000A")
    })
  )
})

// What ComfyUI runs for the sample, with other words and another seed.
const saying = (text: string, seed: number): ApiWorkflow.ApiWorkflow => ({
  "3": {
    class_type: "KSampler",
    inputs: {
      seed,
      steps: 20,
      cfg: 8,
      sampler_name: "euler",
      scheduler: "normal",
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      negative: ["7", 0],
      latent_image: ["5", 0]
    }
  },
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "v1-5-pruned-emaonly.safetensors" } },
  "5": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
  "6": { class_type: "CLIPTextEncode", inputs: { clip: ["4", 1], text } },
  "7": { class_type: "CLIPTextEncode", inputs: { clip: ["4", 1], text: "blurry" } },
  "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
  "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "ComfyUI" } }
})

layer(envWith(FakeComfy.layerClient), { buildPerTest: true })("comfy draw --card", (it) => {
  it.effect("tells what made a picture that ComfyUI saved, from what it ran, and holds no workflow", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({
        "fox.png": yield* savedBy(Samples.txt2imgEditor, saying("a red fox", 7))
      })
      yield* draw([file("fox.png"), "--card", "--out", file("a.svg")])
      const svg = yield* readText(file("a.svg"))
      for (const each of [">a red fox<", ">v1-5-pruned-emaonly<", ">euler \u{b7} normal<", ">7<", ">64 \u{d7} 48<"]) {
        assert.include(svg, each)
      }
      assert.notInclude(svg, "a cat in a hat")
      assert.notMatch(svg, /CDATA|class_type|widgets_values/)
      for (const [, data = ""] of String.matchAll(svg, /base64,([^"]+)"/g)) {
        assert.notInclude(yield* Effect.fromResult(Base64.decodeString(data)), "class_type")
      }
      assert.deepStrictEqual(yield* stderr, [
        "The card shows the prompt, the model, the settings and the seed. --hide leaves out any of these."
      ])
    })
  )

  it.effect("holds the workflow when that is asked for, and is written beside the drawing of it", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "fox.png": yield* savedBy(Samples.txt2imgEditor, Samples.txt2img) })
      yield* draw([file("fox.png"), "--card", "--out", file("a.png"), "--scale", "0.5"])
      assert.isEmpty(Array.filter(yield* stderr, (line) => String.includes(line, "whole workflow")))
      yield* draw([file("fox.png"), "--card", "--embed", "--out", file("b.png"), "--scale", "0.5"])
      assert.deepStrictEqual(Array.takeRight(yield* stderr, 2), [
        "The card shows the prompt, the model, the settings and the seed.",
        "The file has the whole workflow in it too, with its prompts, notes and file names."
      ])
      assert.deepStrictEqual(yield* PngMetadata.textChunks(yield* readBytes(file("a.png"))), {})
      const kept = Option.getOrThrow(yield* PngMetadata.text(yield* readBytes(file("b.png")), "workflow"))
      assert.deepStrictEqual(yield* parseJson(kept), Samples.txt2imgEditor)
    })
  )

  it.effect("leaves off what --hide names", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "fox.png": yield* savedBy(Samples.txt2imgEditor, saying("a red fox", 7)) })
      const hidden = Array.flatMap(["prompt", "seed", "workflow"], (each) => ["--hide", each])
      yield* draw([file("fox.png"), "--card", "--out", file("a.svg"), ...hidden])
      const svg = yield* readText(file("a.svg"))
      assert.notMatch(svg, /red fox|>7<|>Seed</)
      assert.include(svg, ">v1-5-pruned-emaonly<")
      const all = Array.flatMap(["prompt", "models", "loras", "settings", "seed", "workflow"], (each) => [
        "--hide",
        each
      ])
      yield* draw([file("fox.png"), "--card", "--out", file("b.svg"), ...all])
      assert.notMatch(yield* readText(file("b.svg")), /<text/)
      assert.deepStrictEqual(yield* stderr, [
        "The card shows the model and the settings. --hide leaves out any of these."
      ])
    })
  )

  it.effect("leaves the LoRAs in a prompt off too", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({
        "fox.png": yield* savedBy(Samples.txt2imgEditor, saying("a red fox <lora:acme:0.8>", 7))
      })
      yield* draw([file("fox.png"), "--card", "--out", file("a.svg"), "--hide", "loras"])
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">a red fox<")
      assert.notInclude(svg, "acme")
    })
  )

  it.effect("tells what made this picture, of a workflow that saves others too", () =>
    Effect.gen(function* () {
      const prompt = {
        ...saying("a red fox", 7),
        "20": { class_type: "LoadImage", inputs: { image: "photo.png" } },
        "21": { class_type: "SaveImage", inputs: { images: ["20", 0], filename_prefix: "in/photo" } },
        "22": { class_type: "PreviewImage", inputs: { images: ["20", 0] } }
      }
      const saved = yield* savedBy(Samples.txt2imgEditor, prompt)
      const names = ["ComfyUI_00001_.png", "photo_00001_.png", "ComfyUI_temp_abcde_00001_.png", "renamed.png"]
      const file = yield* writeFiles(Record.fromIterableWith(names, (name) => [name, saved]))
      const shown = yield* Effect.forEach(names, (name) =>
        Effect.andThen(
          draw([file(name), "--card", "--out", file("a.svg")]),
          Effect.map(readText(file("a.svg")), (svg) => String.includes(svg, ">a red fox<"))
        )
      )
      assert.deepStrictEqual(shown, [true, false, false, false])
    })
  )

  it.effect("does not tell of a picture what another node made that may have saved it too", () =>
    Effect.gen(function* () {
      const prompt = {
        ...saying("a red fox", 7),
        "20": { class_type: "LoadImage", inputs: { image: "photo.png" } },
        "21": { class_type: "SaveImage", inputs: { images: ["20", 0], filename_prefix: "%year%/ComfyUI" } }
      }
      const file = yield* writeFiles({ "ComfyUI_00001_.png": yield* savedBy(Samples.txt2imgEditor, prompt) })
      yield* draw([file("ComfyUI_00001_.png"), "--card", "--out", file("a.svg")])
      assert.notMatch(yield* readText(file("a.svg")), /a red fox|>Seed</)
    })
  )

  it.effect(
    "knows what made a picture inside a subgraph, by the node that is one, and refuses a node there is not",
    () =>
      Effect.gen(function* () {
        const outside = saying("a red fox", 7)
        const inside = Record.fromEntries(
          Array.map(Record.toEntries(outside), ([id, node]) => [
            `57:${id}`,
            {
              ...node,
              inputs: Record.map(node.inputs, (value) =>
                Option.match(ApiWorkflow.followLink(outside, value), {
                  onNone: () => value,
                  onSome: (source) => [`57:${source.id}`, source.slot]
                })
              )
            }
          ])
        )
        const file = yield* writeFiles({
          "api.json": inside,
          "fox.png": yield* savedBy(Samples.txt2imgEditor, inside)
        })
        const card = (given: string) => draw([file("api.json"), "--card", "--out", file("a.svg"), "--picture", given])
        for (const node of ["57", "57:9", "57_9"]) {
          yield* card(`${node}=${file("fox.png")}`)
          assert.include(yield* readText(file("a.svg")), ">a red fox<")
        }
        assert.isEmpty(Array.filter(yield* stderr, (line) => String.includes(line, "no sketch of")))
        assert.include(yield* refusal(card(`999=${file("fox.png")}`)), "The workflow has no node 999")
      })
  )

  it.effect("shows no sketch of a workflow that did not make the picture", () =>
    Effect.gen(function* () {
      const nodes = Array.makeBy(6, (index) => ({ id: index + 100, type: "Reroute", pos: [index * 300, 0] }))
      const file = yield* writeFiles({
        "other.json": { nodes, links: [] },
        "sampler.json": Samples.txt2imgEditor,
        "fox.png": yield* savedBy(Samples.txt2imgEditor, saying("a red fox", 7))
      })
      const card = ["--card", "--picture", file("fox.png"), "--out", file("a.svg"), "--size", "square"]
      const saysSo = Effect.map(stderr, (lines) => Array.some(lines, (line) => String.includes(line, "no sketch of")))
      yield* draw([file("sampler.json"), ...card])
      assert.isFalse(yield* saysSo)
      yield* draw([file("other.json"), ...card])
      assert.isTrue(yield* saysSo)
      assert.notInclude(yield* readText(file("a.svg")), "node-100")
    })
  )

  it.effect("does not say of another picture that a job or an image's workflow made it", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({
        "fox.png": yield* savedBy(Samples.txt2imgEditor, saying("a red fox", 7)),
        "other.png": picture
      })
      yield* draw([file("fox.png"), "--card", "--picture", file("other.png"), "--out", file("a.svg")])
      assert.include(Array.join(yield* stderr, "\n"), "which may not be what made the picture")
      assert.notInclude(yield* readText(file("a.svg")), ">Seed<")
    })
  )

  it.effect("shows the picture of a job with what it ran", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      yield* Stream.runDrain(client("Run", { workflow: saying("a red fox", 7) }))
      const file = yield* writeFiles({})
      yield* draw(["job:last", "--card", "--out", file("a.svg")])
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">a red fox<")
      assert.include(svg, ">2 \u{d7} 2<")
    })
  )

  it.effect("tells of several pictures only what made all of them", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({
        "fox.png": yield* savedBy(Samples.txt2imgEditor, saying("a red fox", 4101)),
        "again.png": yield* savedBy(Samples.txt2imgEditor, saying("a red fox", 4102)),
        "sampler.json": Samples.txt2imgEditor
      })
      const both = ["--picture", file("fox.png"), "--picture", file("again.png")]
      yield* draw([file("sampler.json"), "--card", "--out", file("a.svg"), ...both])
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">a red fox<")
      assert.notInclude(svg, ">Seed<")
    })
  )

  it.effect("tells of a picture without what ran only what the workflow says, and not its seed", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor, "fox.png": picture })
      const args = [file("sampler.json"), "--card", "--picture", file("fox.png"), "--out", file("a.svg")]
      yield* draw(args)
      const svg = yield* readText(file("a.svg"))
      assert.include(svg, ">a cat in a hat<")
      assert.notInclude(svg, ">Seed<")
      assert.include(Array.join(yield* stderr, "\n"), "so the seed is left out")
      yield* offline(args)
      assert.match(
        Option.getOrThrow(Array.last(yield* stderr)),
        /^The card cannot say what made the picture, for lack of the definition of .*KSampler.* pass --object-info/
      )
      assert.notInclude(yield* readText(file("a.svg")), "a cat in a hat")
    })
  )

  it.effect("says what it lacks, and what does not go together", () =>
    Effect.gen(function* () {
      const file = yield* writeFiles({ "sampler.json": Samples.txt2imgEditor })
      const tried = (...args: ReadonlyArray<string>) =>
        refusal(draw([file("sampler.json"), "--out", file("a.svg"), ...args]))
      assert.match(yield* tried("--card"), /There is no picture for the card\. Give one with --picture/)
      assert.match(yield* tried("--card", "--bare"), /^comfy: --bare: /)
      assert.match(yield* tried("--card", "--transparent"), /^comfy: --transparent: /)
      assert.match(yield* tried("--card", "--only", "3"), /^comfy: --only: /)
      assert.match(yield* tried("--card", "--subgraph", "3"), /^comfy: --subgraph: /)
      assert.match(yield* tried("--hide", "seed"), /^comfy: --hide: .*--card/)
      assert.match(yield* tried("--card", "--hide", "seed", "--embed"), /^comfy: --embed: /)
      assert.match(yield* tried("--card", "--picture", file("sampler.json")), /This is not a PNG, JPEG/)
    })
  )
})

layer(envWith(Looped), { buildPerTest: true })("comfy draw --card, for a job with a loop", (it) => {
  it.effect("shows a picture of a node that the workflow does not have, and not what made it", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      yield* Stream.runDrain(client("Run", { workflow: saying("a red fox", 7) }))
      const file = yield* writeFiles({})
      yield* draw(["job:last", "--card", "--out", file("a.svg")])
      assert.include(yield* readText(file("a.svg")), "<image")
      assert.notInclude(yield* readText(file("a.svg")), "a red fox")
      assert.include(Array.join(yield* stderr, "\n"), "The card does not say what made the picture")
    })
  )
})

layer(envWith(Halted), { buildPerTest: true })("comfy draw, for a job that failed", (it) => {
  it.effect("shows what a job did on nodes whose ids are not numbers", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      const save = { class_type: "SaveImage", inputs: { filename_prefix: "ComfyUI", images: ["photo", 0] } }
      const workflow = {
        photo: { class_type: "LoadImage", inputs: { image: "photo.png" } },
        "57:9": save,
        last: save
      }
      yield* client("UploadImage", { image: picture, filename: "photo.png" })
      yield* client("Run", { workflow }).pipe(Stream.runDrain, Effect.flip)
      const file = yield* writeFiles({})
      const shownOn = Effect.fnUntraced(function* (node: string) {
        yield* draw(["job:last", "--out", file("a.svg"), "--only", node])
        const svg = yield* readText(file("a.svg"))
        return [pictures(svg), String.includes(svg, ">64 \u{D7} 48<"), String.includes(svg, ">Error<")]
      })
      assert.deepStrictEqual(yield* shownOn("57:9"), [1, true, false])
      assert.deepStrictEqual(yield* shownOn("last"), [0, false, true])
    })
  )
})
