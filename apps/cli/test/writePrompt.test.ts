import { assert, describe, effect, layer } from "@effect/vitest"
import {
  Array,
  Effect,
  FileSystem,
  Formatter,
  Option,
  Predicate,
  Record,
  Schema,
  Stdio,
  Stream,
  String as Str
} from "effect"
import { Headers, HttpClient, HttpClientResponse } from "effect/http"
import * as Skills from "effect-comfy/skills"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { PngMetadata } from "effect-comfy/workflow"
import { comfy, folderOf, layerWith, nowhere, queued, refused } from "./comfy.ts"

interface RecordedRequest {
  readonly url: string
  readonly auth: string | undefined
  readonly body: unknown
}

const ChatRequest = Schema.Struct({
  model: Schema.String,
  messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown }))
})

const decodeBody = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const nodeInput = (workflow: Readonly<Record<string, unknown>>, node: string, key: string): unknown => {
  const entry = Option.getOrUndefined(Record.get(workflow, node))
  if (!Predicate.isObject(entry)) {
    return undefined
  }
  const inputs = Option.getOrUndefined(Record.get(entry, "inputs"))
  return Predicate.isObject(inputs) ? Option.getOrUndefined(Record.get(inputs, key)) : undefined
}

/** Runs a program with a language model that answers like this. All other requests go where they would. */
const withFakeApi = (answer: (request: RecordedRequest, attempt: number) => Response) =>
  Effect.fnUntraced(function* <A, E, R>(program: Effect.Effect<A, E, R>) {
    const seen: Array<RecordedRequest> = []
    const others = yield* HttpClient.HttpClient
    const http = HttpClient.make(
      Effect.fnUntraced(function* (request) {
        if (!Str.endsWith(request.url, "/chat/completions")) {
          return yield* others.execute(request)
        }
        const raw = Predicate.isTagged(request.body, "Uint8Array") ? new TextDecoder().decode(request.body.body) : ""
        const body = raw === "" ? undefined : yield* Effect.orElseSucceed(decodeBody(raw), () => raw)
        const recorded: RecordedRequest = {
          url: request.url,
          auth: Option.getOrUndefined(Headers.get(request.headers, "authorization")),
          body
        }
        const attempt = seen.push(recorded)
        return HttpClientResponse.fromWeb(request, answer(recorded, attempt))
      })
    )
    const value = yield* Effect.provideService(program, HttpClient.HttpClient, http)
    return { value, seen }
  })

const completion = (text: string, model = "deepseek-flash"): Response =>
  Response.json({
    id: "chatcmpl-1",
    object: "chat.completion",
    created: 1_700_000_000,
    model,
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 }
  })

const Env = layerWith({
  onPrompt: ({ workflow }) =>
    Effect.succeed(
      FakeComfy.Outcome.cases.Succeed.make({
        outputs: {
          text: {
            text: [`From ComfyUI: ${String(nodeInput(workflow, "write", "prompt"))}`]
          }
        }
      })
    )
})

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/** A workflow of the samples, drawing with another model. */
const drawingWith = (workflow: unknown, model: string) =>
  Effect.map(toJson(workflow), (text) => Str.replaceAll(text, "v1-5-pruned-emaonly", model))

const skillText = (name: string, says: string, metadata: ReadonlyArray<string> = []) =>
  Array.join(
    [
      "---",
      `name: ${name}`,
      "description: Mine.",
      ...(metadata.length > 0 ? ["metadata:", ...metadata] : []),
      "---",
      "",
      says
    ],
    "\n"
  )

/** What the language model was told to do. */
const instructionsIn = (seen: ReadonlyArray<RecordedRequest>) =>
  Effect.gen(function* () {
    const { body } = yield* Effect.fromOption(Array.last(seen))
    return (yield* Schema.decodeUnknownEffect(ChatRequest)(body)).messages[0]?.content
  })

/** Runs the command for "a cat", with a language model that answers "A cat." */
const writtenBy = (...args: ReadonlyArray<string>) =>
  withFakeApi(() => completion("A cat."))(comfy(["write-prompt", "a cat", "--model", "m", ...args], nowhere))

const told = (...args: ReadonlyArray<string>) => Effect.flatMap(writtenBy(...args), ({ seen }) => instructionsIn(seen))

layer(Env)("comfy write-prompt", (it) => {
  it.effect("finds the skill for the model of a workflow, by itself when its file tells enough", () =>
    Effect.gen(function* () {
      const api = yield* drawingWith(Samples.txt2img, "krea2_turbo")
      const file = yield* folderOf({
        "api.json": api,
        "cat.png": yield* PngMetadata.embed(Samples.png(), { prompt: Samples.txt2img }),
        "editor.json": yield* drawingWith(Samples.txt2imgEditor, "krea2_turbo"),
        "nodes.json": Samples.objectInfo,
        "other.json": Samples.txt2img
      })
      const fromApi = yield* writtenBy("--for", file("api.json"))
      assert.strictEqual(yield* instructionsIn(fromApi.seen), Skills.krea2.instructions)
      assert.deepStrictEqual(
        [fromApi.value.out, fromApi.value.err],
        [["A cat."], [`writing for krea-2, the model of ${file("api.json")}`]]
      )

      const fromEditor = yield* writtenBy("--for", file("editor.json"), "--object-info", file("nodes.json"))
      assert.strictEqual(yield* instructionsIn(fromEditor.seen), Skills.krea2.instructions)

      for (const name of ["other.json", "cat.png"]) {
        const { error } = yield* refused(
          ["write-prompt", "a cat", "--model", "m", "--for", file(name), "--object-info", file("nodes.json")],
          nowhere
        )
        assert.match(
          String(error),
          /No skill is for what it makes with v1-5-pruned-emaonly\. Name one with --for: .*krea-2/
        )
      }
    }).pipe(Effect.scoped)
  )

  it.effect("says of a picture that the workflow loads what the request or the skill lacks", () =>
    Effect.gen(function* () {
      const loading = { photo: { class_type: "LoadImage", inputs: { image: "photo.png" } } }
      const changing = { ...loading, look: { class_type: "ReferenceLatent", inputs: { latent: ["photo", 0] } } }
      const filming = {
        "9": { class_type: "SaveAnimatedWEBP", inputs: { images: ["8", 0], filename_prefix: "cat" } }
      }
      const file = yield* folderOf({
        "edit.json": yield* drawingWith({ ...Samples.txt2img, ...changing }, "krea2_turbo"),
        "video.json": yield* drawingWith({ ...Samples.txt2img, ...loading, ...filming }, "wan2.2_i2v"),
        "nodes.json": Samples.objectInfo
      })
      const { value } = yield* writtenBy("--for", file("video.json"))
      assert.deepStrictEqual(value.err.slice(0, 1), [`writing for wan-2-2, the model of ${file("video.json")}`])
      assert.match(value.err[1] ?? "", /Say in the request what it is for/)

      const { error } = yield* refused(
        ["write-prompt", "a cat", "--model", "m", "--for", file("edit.json"), "--object-info", file("nodes.json")],
        nowhere
      )
      assert.match(error.message, /The skill for krea2_turbo is not for what this workflow makes.*Name one with --for/)
    }).pipe(Effect.scoped)
  )

  it.effect("asks ComfyUI for the node classes of a workflow in the editor's format", () =>
    Effect.gen(function* () {
      const file = yield* folderOf({ "editor.json": yield* drawingWith(Samples.txt2imgEditor, "krea2_turbo") })
      const { out } = yield* comfy([
        "write-prompt",
        "three pears",
        "--for",
        file("editor.json"),
        "--clip",
        "a.safetensors",
        "--clip-type",
        "krea2"
      ])
      assert.deepStrictEqual(out, ["From ComfyUI: three pears"])
      const sent = Option.getOrThrow(Array.last(yield* queued))
      assert.strictEqual(sent.prompt["write"]?.inputs["system_prompt"], Skills.krea2.instructions)
    }).pipe(Effect.scoped)
  )

  it.effect("takes the name of a model, and skills of your own", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* folderOf({ "readme.txt": "No skill." })
      for (const [name, text] of [
        ["ink-1", skillText("ink-1", "Write for ink.", ["  model-files: ink 1"])],
        ["krea-2", skillText("krea-2", "Write as I do.", ["  model-files: krea 2"])]
      ] as const) {
        yield* fs.makeDirectory(file(`mine/${name}`), { recursive: true })
        yield* fs.writeFileString(file(`mine/${name}/SKILL.md`), text)
      }
      yield* fs.makeDirectory(file("empty"))
      assert.strictEqual(yield* told("--for", "z_image_turbo_bf16.safetensors"), Skills.zImage.instructions)
      assert.strictEqual(yield* told("--for", "ink1_v2.safetensors", "--skills", file("mine")), "Write for ink.")
      assert.strictEqual(yield* told("--for", "krea2_turbo.safetensors", "--skills", file("mine")), "Write as I do.")
      assert.strictEqual(yield* told("--for", "z-image", "--skills", file("mine")), Skills.zImage.instructions)

      const { error } = yield* refused(
        ["write-prompt", "a cat", "--model", "m", "--for", "krea-2", "--skills", file("empty")],
        nowhere
      )
      assert.match(error.message, /None of its folders has a SKILL\.md/)
    }).pipe(Effect.scoped)
  )

  it.effect("writes with a maker's skill as it is, and the files that its instructions name", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* folderOf({ "secret.txt": "Not theirs." })
      yield* fs.makeDirectory(file("theirs/references"), { recursive: true })
      const says =
        "Read [the guide](./references/guide.txt), `references/gone.md`, linked.md and ../secret.txt. Run scripts/draw.py. See SKILL.md and https://example.com/more.md."
      for (const [name, text] of [
        ["SKILL.md", skillText("theirs", says)],
        ["references/guide.txt", "Begin with the light."],
        ["references/other.txt", "For edits."]
      ] as const) {
        yield* fs.writeFileString(file(`theirs/${name}`), text)
      }
      yield* fs.symlink(file("secret.txt"), file("theirs/linked.md"))
      // As `npx skills add` links the folder of a skill for each agent.
      yield* fs.symlink(file("theirs"), file("linked"))
      for (const target of [file("theirs"), file("theirs/SKILL.md"), file("linked")]) {
        const { seen, value } = yield* writtenBy("--for", target)
        const system = String(yield* instructionsIn(seen))
        assert.isTrue(Str.startsWith(system, says))
        assert.include(system, '<file path="references/guide.txt">\nBegin with the light.\n</file>')
        assert.notMatch(system, /Not theirs|For edits|gone\.md">/)
        assert.match(
          value.err[0] ?? "",
          /SKILL\.md names references\/gone\.md, linked\.md, \.\.\/secret\.txt, which its folder does not have$/
        )
        assert.deepStrictEqual(value.err.slice(1), ["writing with theirs and its references/guide.txt"])
        assert.deepStrictEqual(value.out, ["A cat."])
      }
    }).pipe(Effect.scoped)
  )

  it.effect("fails when the language model writes nothing", () =>
    Effect.gen(function* () {
      const { value } = yield* withFakeApi(() => completion(" \n"))(
        refused(["write-prompt", "a cat", "--for", "krea-2", "--model", "m"], nowhere)
      )
      assert.match(value.error.message, /the language model: It answered without a prompt/)
    })
  )

  it.effect("says in one line why the language model could not be asked", () =>
    Effect.gen(function* () {
      const { value } = yield* withFakeApi(() => Response.json({ error: { message: "No such key" } }, { status: 401 }))(
        refused(["write-prompt", "a cat", "--for", "krea-2", "--model", "m"], nowhere)
      )
      assert.match(value.error.message, /^the language model: InvalidKey/)
    })
  )

  it.effect("writes a prompt with a bundled skill over an OpenAI-compatible API without calling ComfyUI", () =>
    Effect.gen(function* () {
      const { seen, value } = yield* withFakeApi(() =>
        completion("Two shopkeepers shaking hands on a brick street at dusk.")
      )(
        comfy(["write-prompt", "two shopkeepers shaking hands", "--for", "krea-2", "--model", "deepseek-flash"], {
          ...nowhere,
          DEEPSEEK_API_KEY: "ds-secret"
        })
      )

      assert.deepStrictEqual(value.out, ["Two shopkeepers shaking hands on a brick street at dusk."])
      assert.strictEqual(seen.length, 1)
      const first = Option.getOrThrow(Array.head(seen))
      assert.strictEqual(first.url, "https://api.deepseek.com/chat/completions")
      assert.strictEqual(first.auth, "Bearer ds-secret")
      const decoded = yield* Schema.decodeUnknownEffect(ChatRequest)(first.body)
      assert.strictEqual(decoded.model, "deepseek-flash")
      assert.strictEqual(decoded.messages[0]?.role, "system")
      assert.strictEqual(decoded.messages[0]?.content, Skills.krea2.instructions)
      assert.strictEqual(decoded.messages[1]?.role, "user")
      assert.strictEqual(decoded.messages[1]?.content, "two shopkeepers shaking hands")
    })
  )

  it.effect.each<
    readonly [what: string, env: Readonly<Record<string, string>>, args: ReadonlyArray<string>, sent: string]
  >([
    ["OpenAI's to OpenAI", { OPENAI_API_KEY: "oa", DEEPSEEK_API_KEY: "ds" }, [], "https://api.openai.com/v1 oa"],
    [
      "OpenAI's to its own base URL",
      { OPENAI_API_KEY: "oa", OPENAI_BASE_URL: "http://10.0.0.2/v1" },
      [],
      "http://10.0.0.2/v1 oa"
    ],
    [
      "none of them elsewhere",
      { OPENAI_API_KEY: "oa", DEEPSEEK_API_KEY: "ds" },
      ["--api-url", "http://10.0.0.3/v1"],
      "http://10.0.0.3/v1 none"
    ],
    [
      "DeepSeek's to DeepSeek",
      { OPENAI_API_KEY: "oa", DEEPSEEK_API_KEY: "ds" },
      ["--api-url", "https://api.deepseek.com"],
      "https://api.deepseek.com ds"
    ],
    [
      "this command's own anywhere",
      { OPENAI_API_KEY: "oa", COMFY_PROMPT_API_KEY: "own", COMFY_PROMPT_API_URL: "http://10.0.0.4/v1/" },
      [],
      "http://10.0.0.4/v1 own"
    ]
  ])("sends an API key only to whom it is for: %s", ([, env, args, sent]) =>
    Effect.gen(function* () {
      const { seen } = yield* withFakeApi(() => completion("A cat."))(
        comfy(["write-prompt", "a cat", "--for", "krea-2", "--model", "m", ...args], { ...nowhere, ...env })
      )
      const { auth, url } = Option.getOrThrow(Array.head(seen))
      assert.strictEqual(
        `${Str.replace(url, "/chat/completions", "")} ${Str.replace(auth ?? "none", "Bearer ", "")}`,
        sent
      )
    })
  )

  it.effect("prints the prompt when --out cannot be written", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* folderOf({})
      yield* fs.symlink(file("nowhere/prompt.txt"), file("prompt.txt"))
      const { value } = yield* withFakeApi(() => completion("A cat."))(
        refused(["write-prompt", "a cat", "--for", "krea-2", "--model", "m", "--out", file("prompt.txt")], nowhere)
      )
      assert.strictEqual(value.error.message, `${file("prompt.txt")}: There is no such file`)
      assert.deepStrictEqual(value.out, ["A cat."])
    }).pipe(Effect.scoped)
  )

  it.effect("respects --api-url, loads a local SKILL.md, reads stdin, and writes --out", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const customSkill = Array.join(
        ["---", "name: custom-model", "description: Custom test skill.", "---", "", "Always start with CUSTOM:"],
        "\n"
      )
      const file = yield* folderOf({ "SKILL.md": customSkill })
      const outFile = file("prompt.txt")
      const stdin = Stream.make(new TextEncoder().encode("  a ceramic cup on oak  \n"))
      const stdio = yield* Stdio.Stdio

      const { seen, value } = yield* withFakeApi(() => completion("CUSTOM: a ceramic cup on oak", "local-llm"))(
        comfy(
          [
            "write-prompt",
            "-",
            "--for",
            file("SKILL.md"),
            "--model",
            "local-llm",
            "--api-url",
            "http://127.0.0.1:11434/v1",
            "--out",
            outFile
          ],
          nowhere
        ).pipe(Effect.provideService(Stdio.Stdio, { ...stdio, stdin }))
      )

      assert.deepStrictEqual(value.out, [])
      assert.deepStrictEqual(value.err, [`wrote ${outFile}`])
      assert.strictEqual(yield* fs.readFileString(outFile), "CUSTOM: a ceramic cup on oak\n")
      const first = Option.getOrThrow(Array.head(seen))
      assert.strictEqual(first.url, "http://127.0.0.1:11434/v1/chat/completions")
      assert.isUndefined(first.auth)
      const decoded = yield* Schema.decodeUnknownEffect(ChatRequest)(first.body)
      assert.strictEqual(decoded.messages[0]?.content, "Always start with CUSTOM:")
      assert.strictEqual(decoded.messages[1]?.content, "a ceramic cup on oak")
    }).pipe(Effect.scoped)
  )

  it.effect("retries once when the OpenAI-compatible API returns a transient 503", () =>
    Effect.gen(function* () {
      const { seen, value } = yield* withFakeApi((_, attempt) =>
        attempt === 1
          ? Response.json({ error: { message: "Overloaded" } }, { status: 503 })
          : completion("Recovered prompt.")
      )(
        comfy(["write-prompt", "a foggy bridge", "--for", "flux-3-klein"], {
          ...nowhere,
          OPENAI_MODEL: "gpt-6-luna",
          OPENAI_API_KEY: "oa-key"
        })
      )

      assert.strictEqual(seen.length, 2)
      assert.deepStrictEqual(value.out, ["Recovered prompt."])
      assert.strictEqual(seen[0]?.url, "https://api.openai.com/v1/chat/completions")
    })
  )

  it.effect("runs inside ComfyUI with --clip and --clip-type", () =>
    Effect.gen(function* () {
      const before = (yield* queued).length
      const { out } = yield* comfy([
        "write-prompt",
        "three pears on linen",
        "--for",
        "moss-image",
        "--clip",
        "qwen3.5_9b_w4a8_gptq.safetensors",
        "--clip-type",
        "moss_image",
        "--thinking",
        "--seed",
        "7"
      ])

      assert.deepStrictEqual(out, ["From ComfyUI: three pears on linen"])
      const sent = Option.getOrThrow(Array.last(yield* queued))
      assert.strictEqual((yield* queued).length, before + 1)
      assert.strictEqual(sent.prompt["load"]?.inputs["clip_name"], "qwen3.5_9b_w4a8_gptq.safetensors")
      assert.strictEqual(sent.prompt["load"]?.inputs["type"], "moss_image")
      assert.strictEqual(sent.prompt["write"]?.inputs["system_prompt"], Skills.mossImage.instructions)
      assert.strictEqual(sent.prompt["write"]?.inputs["thinking"], true)
      assert.strictEqual(sent.prompt["write"]?.inputs["sampling_mode.seed"], 7)
    })
  )

  it.effect.each<readonly [what: string, args: ReadonlyArray<string>, says: RegExp]>([
    [
      "unknown skill",
      ["write-prompt", "a cat", "--for", "no-such-model", "--model", "m"],
      /no workflow, model or skill.*krea-2/
    ],
    ["missing model", ["write-prompt", "a cat", "--for", "krea-2"], /Name a language model/],
    [
      "clip without clip-type",
      ["write-prompt", "a cat", "--for", "krea-2", "--clip", "a.safetensors"],
      /Both --clip and --clip-type/
    ],
    [
      "clip combined with model",
      ["write-prompt", "a cat", "--for", "krea-2", "--clip", "a.safetensors", "--clip-type", "krea2", "--model", "m"],
      /not both/
    ],
    ["empty request", ["write-prompt", "   ", "--for", "krea-2", "--model", "m"], /empty/]
  ])("refuses invalid usage: %s", ([, args, says]) =>
    Effect.gen(function* () {
      const { error } = yield* refused(args, nowhere)
      assert.isTrue(Predicate.isTagged(error, "Unusable"))
      assert.match(error.message, says)
    })
  )
})

/** A language model that chooses this one when it is asked to choose, and writes otherwise. */
const choosing = (label: string) =>
  withFakeApi(({ body }) =>
    completion(Str.includes(Formatter.formatJson(body), "Which model should make") ? `{"model": "${label}"}` : "A cat.")
  )

/** A ComfyUI with these files of models. */
const having = (models: FakeComfy.Options["models"]) =>
  Effect.provide(layerWith({ ...(models !== undefined && { models }) }))

describe("comfy write-prompt without --for", () => {
  effect("has the language model choose among the models that ComfyUI has, and says so", () =>
    Effect.gen(function* () {
      const { seen, value } = yield* choosing("ideogram-4")(comfy(["write-prompt", "a poster", "--model", "m"]))
      assert.strictEqual(seen.length, 2)
      const asked = Formatter.formatJson(Array.head(seen))
      assert.include(asked, "krea-2")
      assert.notInclude(asked, "moss-image")
      assert.strictEqual(yield* instructionsIn(seen), Skills.ideogram4.instructions)
      assert.deepStrictEqual(value.out, ["A cat."])
      assert.deepStrictEqual(value.err, [
        `writing for ideogram-4, since its skill says: Good at lettering, such as signs, logos and captions, and at designs with a set layout and set colours.\nchosen from ideogram-4, krea-2. Name another with --for`
      ])
    }).pipe(
      having({
        diffusion_models: ["krea2_turbo.safetensors", "ideogram_4.6.safetensors"],
        checkpoints: ["v1-5-pruned-emaonly.safetensors"]
      })
    )
  )

  effect("asks nobody when only one of them has a skill", () =>
    Effect.gen(function* () {
      const { seen, value } = yield* choosing("krea-2")(comfy(["write-prompt", "a cat", "--model", "m"]))
      assert.strictEqual(seen.length, 1)
      assert.deepStrictEqual(value.err, ["writing for krea-2, the only model of this ComfyUI with a skill"])
    }).pipe(having({ diffusion_models: ["krea2_turbo.safetensors"], checkpoints: [] }))
  )

  effect("says so when none of them has a skill", () =>
    Effect.gen(function* () {
      const { value } = yield* choosing("krea-2")(refused(["write-prompt", "a cat", "--model", "m"]))
      assert.match(value.error.message, /^ComfyUI: No skill is for a model that it has\. Name one with --for: .*krea-2/)
    }).pipe(having({ checkpoints: ["v1-5-pruned-emaonly.safetensors"], diffusion_models: [] }))
  )

  effect("fails when the language model chooses a model that there isn't", () =>
    Effect.gen(function* () {
      const { value } = yield* choosing("midjourney")(refused(["write-prompt", "a cat", "--model", "m"]))
      assert.match(value.error.message, /^the language model: /)
    }).pipe(having({ diffusion_models: ["krea2_turbo.safetensors", "ideogram_4.6.safetensors"], checkpoints: [] }))
  )
})
