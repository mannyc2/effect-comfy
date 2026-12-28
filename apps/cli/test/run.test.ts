/** `comfy run`: what it queues, prints and saves. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Option, Record, Schema, String } from "effect"
import { CliError } from "effect/cli"
import { TestClock } from "effect/testing"
import { ComfyError, ComfySchema } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { Template } from "effect-comfy/workflow"
import { Unusable } from "../src/internal/unusable.ts"
import { comfy, folderOf, layerWith, nowhere, parsed, printed, queued, refused, until } from "./comfy.ts"

const eventsIn = (lines: ReadonlyArray<string>) => Effect.forEach(lines, (line) => parsed(ComfySchema.RunEvent)([line]))

// The inputs of a node of the last prompt that ComfyUI was given.
const inputsOf = (nodeId: string) =>
  Effect.map(
    queued,
    (prompts) =>
      Option.getOrUndefined(Option.flatMap(Array.last(prompts), ({ prompt }) => Record.get(prompt, nodeId)))?.inputs
  )

const fails = {
  "3": { class_type: "Fails", inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
}

layer(layerWith({}), { buildPerTest: true })("comfy run", (it) => {
  it.effect("prints each event as a line, and saves the images in a folder it makes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      const { err, out } = yield* comfy(["run", at("fox.json"), "--out", at("images/today")])
      const events = yield* eventsIn(out)
      assert.isTrue(Array.some(events, (event) => ComfySchema.RunEvent.guards.Progress(event)))
      assert.isTrue(ComfySchema.RunEvent.guards.Succeeded(events.at(-1)))
      const saved = at(`images/today/${FakeComfy.outputImage.filename}`)
      assert.deepStrictEqual(yield* fs.readFile(saved), FakeComfy.imageBytes)
      assert.deepStrictEqual(err, [`saved ${saved}`])
    })
  )

  it.effect("prints why a prompt failed, after making the folder for its images", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({ "fails.json": fails })
      const { err, error } = yield* refused(["run", at("fails.json"), "--out", at("images")])
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.strictEqual(error.tag, "Run")
      assert.strictEqual((yield* parsed(ComfyError.RunFailed)(err)).exceptionType, "torch.OutOfMemoryError")
      assert.deepStrictEqual(yield* fs.readDirectory(at("images")), [])
    })
  )

  it.effect("says in a line that it may not make the folder for its images, before it runs anything", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      yield* fs.makeDirectory(at("locked"), { mode: 0o555 })
      const { error } = yield* refused(["run", at("fox.json"), "--out", at("locked/today")])
      assert.instanceOf(error, Unusable)
      assert.strictEqual(error.message, `${at("locked/today")}: Permission denied`)
      assert.deepStrictEqual(yield* queued, [])
    })
  )

  it.effect("says whom it waits for, when ComfyUI does not answer", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      const passing = Effect.forever(Effect.andThen(TestClock.adjust("100 millis"), Effect.yieldNow))
      const { err } = yield* Effect.raceFirst(refused(["run", at("fox.json")], nowhere), passing)
      const [waiting, error = "", where, ...more] = err
      assert.strictEqual(waiting, "waiting for ComfyUI at http://127.0.0.1:1/")
      assert.include(error, '"message": "ComfyUI could not be reached"')
      assert.include(where, "No answer from ComfyUI at http://127.0.0.1:1/.")
      assert.deepStrictEqual(more, [])
    })
  )

  it.effect("says it no longer once ComfyUI has the prompt", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "waits.json": { "1": { class_type: "Waits", inputs: {} } } })
      // Past when it would, and before the client asks ComfyUI anything whose real answer this clock would not wait for.
      yield* until("Queued", ["run", at("waits.json")], {}, TestClock.adjust("3 seconds"))
      assert.deepStrictEqual((yield* printed).err, [])
    })
  )

  it.effect.each<
    readonly [what: string, sets: ReadonlyArray<string>, nodeId: string, inputs: Readonly<Record<string, unknown>>]
  >([
    ["a text that looks like a number", ["Positive.text=007"], "6", { text: "007" }],
    ["a number, leaving the others", ["3.steps=25"], "3", { steps: 25, seed: 156680208700286 }],
    ["an empty text", ["Negative.text="], "7", { text: "" }],
    ["a text with a =", ["Positive.text=a=b"], "6", { text: "a=b" }]
  ])("sets %s", ([, sets, nodeId, inputs]) =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      const { out } = yield* comfy(["run", at("fox.json"), ...Array.flatMap(sets, (set) => ["--set", set])])
      assert.isTrue(ComfySchema.RunEvent.guards.Succeeded((yield* eventsIn(out)).at(-1)))
      const sent = yield* inputsOf(nodeId)
      assert.deepStrictEqual(sent, { ...sent, ...inputs })
    })
  )

  it.effect.each(["=a fox", "Positive.text"])("refuses --set %j", (set) =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      const { error } = yield* refused(["run", at("fox.json"), "--set", set])
      assert.instanceOf(error, CliError.ShowHelp)
      assert.isNotEmpty(error.errors)
      assert.deepStrictEqual(yield* queued, [])
    })
  )

  it.effect("says everything that is wrong with the values, and queues nothing", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      const sets = ["3.steps=0", "3.seed=0x10", "3.cfg=1e999", "Nowhere.x=1"]
      const { err, error } = yield* refused(["run", at("fox.json"), ...Array.flatMap(sets, (set) => ["--set", set])])
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.strictEqual(error.tag, "RunTemplate")
      const { problems } = yield* parsed(Template.TemplateInvalid)(err)
      assert.deepStrictEqual(problems, [
        { _tag: "BelowMin", nodeId: "3", classType: "KSampler", input: "steps", value: 0, min: 1 },
        { _tag: "WrongKind", nodeId: "3", classType: "KSampler", input: "seed", type: "INT", value: "0x10" },
        { _tag: "WrongKind", nodeId: "3", classType: "KSampler", input: "cfg", type: "FLOAT", value: "1e999" },
        { _tag: "UnknownName", name: "Nowhere.x", closest: [] }
      ])
      assert.deepStrictEqual(yield* queued, [])
    })
  )

  it.effect("--only has ComfyUI run an output and what it depends on", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "two.json": { ...Samples.txt2img, "10": Samples.txt2img["9"] } })
      yield* comfy(["run", at("two.json"), "--only", "10"])
      assert.deepStrictEqual(
        Array.map(yield* queued, (body) => body.partial_execution_targets),
        [["10"]]
      )
    })
  )

  it.effect("--only lists and sets the inputs of that output, though another names an image ComfyUI lacks", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({
        "upscale.json": {
          ...Samples.upscale,
          "8": { class_type: "LoadImage", inputs: { image: "bird.png" } },
          "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "bird" } }
        }
      })
      assert.instanceOf((yield* refused(["run", at("upscale.json"), "--params"])).error, RpcCli.ProcedureFailed)
      const big = ["run", at("upscale.json"), "--only", "Big"]
      const { parameters } = yield* parsed(Template.Description)((yield* comfy([...big, "--params"])).out)
      assert.include(
        Array.map(parameters, ({ address }) => address),
        "2.scale_by"
      )
      yield* comfy([...big, "--set", "Upscale.scale_by=3"])
      assert.strictEqual((yield* inputsOf("2"))?.["scale_by"], 3)
    })
  )

  it.effect("--randomize-seeds draws a new value for a seed that --set leaves out", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      yield* comfy(["run", at("fox.json"), "--randomize-seeds"])
      const seed = (yield* inputsOf("3"))?.["seed"]
      assert.isNumber(seed)
      assert.notStrictEqual(seed, 156680208700286)
      yield* comfy(["run", at("fox.json"), "--randomize-seeds", "--set", "3.seed=7"])
      assert.strictEqual((yield* inputsOf("3"))?.["seed"], 7)
    })
  )

  it.effect("--front queues it ahead of the others, also with values set", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      for (const flags of [[], ["--front"], ["--set", "3.steps=2"], ["--set", "3.steps=2", "--front"]]) {
        yield* comfy(["run", at("fox.json"), ...flags])
      }
      assert.deepStrictEqual(
        Array.map(yield* queued, ({ front }) => front === true),
        [false, true, false, true]
      )
    })
  )

  it.effect("runs a file with the values that its settings give", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({
        "fox.json": Samples.txt2img,
        "fox.template.json": { params: { subject: { input: "Positive.text", default: "a heron" } } }
      })
      yield* comfy(["run", at("fox.json")])
      assert.strictEqual((yield* inputsOf("6"))?.["text"], "a heron")
    })
  )

  it.effect("--params lists the inputs and queues nothing", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      const { parameters } = yield* parsed(Template.Description)(
        (yield* comfy(["run", at("fox.json"), "--params"])).out
      )
      assert.include(
        Array.map(parameters, ({ address }) => address),
        "6.text"
      )
      assert.deepStrictEqual(yield* queued, [])
    })
  )

  it.effect.each<readonly [what: string, reference: string, set: string]>([
    ["a file in the editor's format", "editor.json", "Positive.text"],
    ["a PNG, by the settings beside it", "fox.png", "subject"],
    ["a file, by the settings given", "editor.json --settings fox.template.json", "subject"],
    ["one saved in ComfyUI, by the settings it holds", "saved:txt2img.json", "prompt"]
  ])("runs %s", ([, reference, name]) =>
    Effect.gen(function* () {
      const at = yield* folderOf({
        "editor.json": Samples.txt2imgEditor,
        "fox.png": Samples.png(
          Samples.pngText("prompt", yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(Samples.txt2img))
        ),
        "fox.template.json": { params: { subject: { input: "Positive.text" } } }
      })
      const args = Array.map(String.split(reference, " "), (each) =>
        String.startsWith(each, "saved:") || String.startsWith(each, "--") ? each : at(each)
      )
      yield* comfy(["run", ...args, "--set", `${name}=an owl`])
      assert.strictEqual((yield* inputsOf("6"))?.["text"], "an owl")
    })
  )

  it.effect("runs a workflow of the gallery", () =>
    Effect.gen(function* () {
      yield* comfy(["run", "gallery:comfyui-scaler/scale-photo"])
      assert.deepStrictEqual(yield* inputsOf("2:4"), {
        image: ["1", 0],
        upscale_method: "area",
        scale_by: 3,
        sharpen: false
      })
    })
  )

  it.effect("uploads the file for an input whose own ComfyUI lacks", () =>
    Effect.gen(function* () {
      // Saved on another server, which had bird.png.
      const elsewhere = Record.set(Samples.upscale, "1", {
        class_type: "LoadImage",
        inputs: { image: "bird.png" },
        _meta: { title: "Photo" }
      })
      const at = yield* folderOf({ "upscale.json": elsewhere, "bird.png": FakeComfy.imageBytes })
      const upload = ["run", at("upscale.json"), "--upload", `Photo.image=${at("bird.png")}`]
      const { parameters } = yield* parsed(Template.Description)((yield* comfy([...upload, "--params"])).out)
      assert.include(
        Array.map(parameters, ({ address }) => address),
        "1.image"
      )
      yield* comfy([...upload, "--set", "Upscale.scale_by=3"])
      assert.strictEqual((yield* inputsOf("2"))?.["scale_by"], 3)
      assert.strictEqual((yield* inputsOf("1"))?.["image"], "bird.png")
      const { error } = yield* refused(["run", at("upscale.json"), "--upload", `Photo.image=${at("gone.png")}`])
      assert.include(String.String(error), `${at("gone.png")}: There is no such file`)
    })
  )

  it.effect("sets a model in place of one that ComfyUI lacks", () =>
    Effect.gen(function* () {
      const elsewhere = Record.set(Samples.txt2img, "4", {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: "theirs.safetensors" }
      })
      const at = yield* folderOf({ "fox.json": elsewhere })
      const model = "sd_xl_base_1.0.safetensors"
      const run = ["run", at("fox.json"), "--set", `4.ckpt_name=${model}`]
      const { parameters } = yield* parsed(Template.Description)((yield* comfy([...run, "--params"])).out)
      assert.lengthOf(
        Array.filter(parameters, ({ value }) => value === "theirs.safetensors"),
        1
      )
      yield* comfy(run)
      assert.strictEqual((yield* inputsOf("4"))?.["ckpt_name"], model)
    })
  )

  it.effect("has ComfyUI keep the workflow in the files it saves, unless told not to", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "editor.json": Samples.txt2imgEditor })
      yield* comfy(["run", at("editor.json")])
      yield* comfy(["run", at("editor.json"), "--no-embed"])
      assert.deepStrictEqual(
        Array.map(yield* queued, ({ extra_data }) => extra_data?.extra_pnginfo),
        [{ workflow: Samples.txt2imgEditor }, {}]
      )
    })
  )
})
