import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Option, Predicate, Record, Schema, Stdio, Stream } from "effect"
import { Headers, HttpClient, HttpClientResponse } from "effect/http"
import * as Skills from "effect-comfy/skills"
import { FakeComfy } from "effect-comfy/testing"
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

const withFakeApi = (answer: (request: RecordedRequest, attempt: number) => Response) =>
  Effect.fnUntraced(function* <A, E, R>(program: Effect.Effect<A, E, R>) {
    const seen: Array<RecordedRequest> = []
    const http = HttpClient.make(
      Effect.fnUntraced(function* (request) {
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

layer(Env)("comfy write-prompt", (it) => {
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
    ["unknown skill", ["write-prompt", "a cat", "--for", "no-such-model", "--model", "m"], /Unknown skill.*krea-2/],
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
