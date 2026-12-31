import { OpenAiClient } from "@effect/ai-openai-compat"
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Effect,
  FileSystem,
  Formatter,
  Layer,
  Option,
  Predicate,
  Record,
  Ref,
  Result,
  Schema,
  Stream,
  String
} from "effect"
import { DecisionModel, Model, Skill } from "effect/ai"
import { Base64 } from "effect/encoding"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Compare, Eval } from "effect-comfy/eval"
import * as Skills from "effect-comfy/skills"
import { FakeComfy } from "effect-comfy/testing"
import * as Benchmark from "../src/prompt-bench/Benchmark.ts"
import * as BlindPairs from "../src/prompt-bench/BlindPairs.ts"
import * as DeepSeek from "../src/prompt-bench/DeepSeek.ts"
import { type Idea, loadPublicIdeas, wordCount } from "../src/prompt-bench/Ideas.ts"
import * as Sameness from "../src/prompt-bench/Sameness.ts"

const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff
  for (const byte of bytes) {
    c ^= byte
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const typed = Bytes.concat([new TextEncoder().encode(type), data])
  const out = new Uint8Array(8 + typed.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(typed, 4)
  view.setUint32(4 + typed.length, crc32(typed))
  return out
}

const deflate = (bytes: Uint8Array): Effect.Effect<Uint8Array> =>
  Stream.fromReadableStream({
    evaluate: (): ReadableStream<Uint8Array> =>
      Stream.toReadableStream(Stream.make(bytes.slice())).pipeThrough(new CompressionStream("deflate")),
    onError: (cause) => cause
  }).pipe(Stream.mkUint8Array, Effect.orDie)

// Creates a real valid RGB PNG carrying an optional `tEXt` metadata tag so both
// `Sameness` (pixel decoder) and the fake vision judge can inspect it.
const makePng = Effect.fnUntraced(function* (options: {
  readonly width: number
  readonly height: number
  readonly pixel: (x: number, y: number) => readonly [r: number, g: number, b: number]
  readonly note: string
}) {
  const { height, note, pixel, width } = options
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = new Uint8Array(height * (1 + width * 3))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3)
    raw[rowStart] = 0
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y)
      const at = rowStart + 1 + x * 3
      raw[at] = r
      raw[at + 1] = g
      raw[at + 2] = b
    }
  }
  const compressed = yield* deflate(raw)
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const textData = new TextEncoder().encode(`bench\0${note}`)
  return Bytes.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("tEXt", textData),
    chunk("IDAT", compressed),
    chunk("IEND", new Uint8Array(0))
  ])
})

interface Counts {
  readonly textsInComfy: number
  readonly textsAtDeepSeek: number
  readonly pictures: number
  readonly looks: number
}

const zero: Counts = { textsInComfy: 0, textsAtDeepSeek: 0, pictures: 0, looks: 0 }

const bump = (ref: Ref.Ref<Counts>, key: keyof Counts) =>
  Ref.update(ref, (counts) => ({ ...counts, [key]: counts[key] + 1 }))

const ChatBody = Schema.fromJsonString(
  Schema.Struct({
    messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown })),
    response_format: Schema.optional(Schema.Unknown)
  })
)

/** How `LanguageDecisionModel` asks whether something is true. */
const question = /^Question "(.+)":\nIs this true\?\n(.+)$/gmu

const nodeInput = (workflow: Readonly<Record<string, unknown>>, node: string, key: string): unknown => {
  const entry = Option.getOrUndefined(Record.get(workflow, node))
  if (!Predicate.isObject(entry)) {
    return undefined
  }
  const inputs = Option.getOrUndefined(Record.get(entry, "inputs"))
  return Predicate.isObject(inputs) ? Option.getOrUndefined(Record.get(inputs, key)) : undefined
}

const withLayer =
  <ROut, ELayer, RIn>(provided: Layer.Layer<ROut, ELayer, RIn>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.scoped(Effect.flatMap(Layer.build(provided), (services) => Effect.provide(effect, services)))

const fakeDeepSeekLayer = (counts: Ref.Ref<Counts>) => {
  let take = 0
  const http = HttpClient.make(
    Effect.fnUntraced(function* (request) {
      const raw = Predicate.isTagged(request.body, "Uint8Array") ? new TextDecoder().decode(request.body.body) : "{}"
      const body = yield* Effect.orDie(Schema.decodeEffect(ChatBody)(raw))
      const system = body.messages[0]?.content
      const last = body.messages[body.messages.length - 1]?.content
      let content: string
      if (body.response_format === undefined) {
        yield* bump(counts, "textsAtDeepSeek")
        const addGulls = Predicate.isString(system) && String.includes(system, "Always add gulls")
        content = `${Predicate.isString(last) ? last : ""} at night${addGulls ? " with gulls" : ""}, take ${++take}`
      } else {
        yield* bump(counts, "looks")
        const parts = Array.isArray(last) ? last : []
        const textPart = Array.findLast(
          parts,
          (part) => Predicate.isObject(part) && "text" in part && Predicate.isString(part.text)
        )
        const promptText = Predicate.isString(last)
          ? last
          : Option.isSome(textPart) && Predicate.isObject(textPart.value) && Predicate.isString(textPart.value.text)
            ? textPart.value.text
            : ""
        const imagePart = Array.findFirst(parts, (part) => Predicate.isObject(part) && "image_url" in part)
        let haystack = String.split(promptText, "\n\nQuestion ")[0] ?? ""
        if (Option.isSome(imagePart) && Predicate.isObject(imagePart.value)) {
          const imageUrl = Option.getOrUndefined(Record.get(imagePart.value, "image_url"))
          if (Predicate.isObject(imageUrl) && Predicate.isString(imageUrl["url"])) {
            const b64 = String.split(imageUrl["url"], ",")[1] ?? ""
            const decoded = Base64.decode(b64)
            haystack = Result.isSuccess(decoded) ? new TextDecoder("latin1").decode(decoded.success) : ""
          }
        }
        const statements = Record.fromEntries(
          Array.map(Array.fromIterable(String.matchAll(promptText, question)), ([, key = "", statement = ""]) => [
            key,
            statement
          ])
        )
        const answers = Record.map(statements, (statement) => {
          if (String.includes(statement, "physically and spatially consistent")) {
            return !String.includes(haystack, "three hands")
          }
          if (String.includes(statement, "no unrequested people")) {
            return true
          }
          const needle = String.includes(statement, ": ") ? (String.split(statement, ": ")[1] ?? statement) : statement
          return String.includes(haystack, needle)
        })
        content = Formatter.formatJson(answers)
      }
      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          id: "chatcmpl-bench",
          object: "chat.completion",
          created: 1_700_000_000,
          model: "deepseek-flash",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }
        })
      )
    })
  )
  return OpenAiClient.layer({ apiUrl: "https://api.deepseek.com" }).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http))
  )
}

const fakeComfyLayer = (counts: Ref.Ref<Counts>) =>
  FakeComfy.layerClientWith({
    onPrompt: ({ promptId, workflow }) =>
      Effect.gen(function* () {
        if (Record.has(workflow, "write")) {
          yield* bump(counts, "textsInComfy")
          const rawPrompt = nodeInput(workflow, "write", "prompt")
          const rawSeed = nodeInput(workflow, "write", "sampling_mode.seed")
          const prompt = Predicate.isString(rawPrompt) ? rawPrompt : ""
          const seed = Predicate.isNumber(rawSeed) ? `${rawSeed}` : ""
          return FakeComfy.Outcome.cases.Succeed.make({
            outputs: { text: { text: [`${prompt}, comfy take ${seed}`] } }
          })
        }
        yield* bump(counts, "pictures")
        const rawText = nodeInput(workflow, "text", "text")
        const promptText = Predicate.isString(rawText) ? rawText : ""
        const rawSampleSeed = nodeInput(workflow, "sample", "seed")
        const seed = Predicate.isNumber(rawSampleSeed) ? rawSampleSeed : 1
        const hasGulls = String.includes(promptText, "with gulls")
        // Make pictures with `with gulls` vary dramatically across seeds (low layout correlation, high colour distance),
        // while baseline pictures share a closer composition across seeds.
        const bytes = yield* makePng({
          width: 48,
          height: 48,
          note: promptText,
          pixel: (x, y) =>
            hasGulls && seed === 2 ? [(47 - x) * 5, 220 - y * 3, 210] : [x * 5, y * 4 + (seed === 2 ? 10 : 0), 40]
        })
        const file = { ...FakeComfy.outputImage, filename: `${promptId}.png` }
        return FakeComfy.Outcome.cases.Succeed.make({
          outputs: { save: { images: [file] } },
          files: [{ file, bytes }]
        })
      })
  })

const smallIdeas: ReadonlyArray<Idea> = Array.map(
  ["a lighthouse", "two cats", "a bicycle", "an empty diner", "a kite", "three pears", "a tram", "an old man"],
  (prompt) => ({
    id: prompt,
    prompt,
    checks: [prompt, "at night", "with gulls"],
    width: 1024,
    height: 1024
  })
)

const skillVersion = (version: string, extra = ""): Skill.Skill =>
  Skill.make({
    frontmatter: {
      ...Skills.krea2.frontmatter,
      metadata: { ...Skills.krea2.frontmatter.metadata, version }
    },
    instructions: `${Skills.krea2.instructions}${extra}`
  })

layer(NodeServices.layer)("prompt-bench", (it) => {
  it.effect("validates all 50 self-written public ideas (25 short < 20 words, 25 detailed, multiples of 16)", () =>
    Effect.gen(function* () {
      const ideas = yield* loadPublicIdeas
      assert.strictEqual(ideas.length, 50)
      assert.strictEqual(Array.dedupe(Array.map(ideas, ({ id }) => id)).length, 50)
      const shortCount = Array.filter(ideas, ({ prompt }) => wordCount(prompt) < 20).length
      assert.strictEqual(shortCount, 25)
      for (const idea of ideas) {
        assert.strictEqual(idea.width % 16, 0)
        assert.strictEqual(idea.height % 16, 0)
        assert.isAtLeast(idea.checks.length, 2)
      }
    })
  )

  it.effect("measures identical PNGs as layout 1 / colour 0 and inverted PNGs as varied", () =>
    Effect.gen(function* () {
      const a = yield* makePng({ width: 48, height: 48, note: "a", pixel: (x, y) => [x * 5, y * 5, 60] })
      const b = yield* makePng({ width: 48, height: 48, note: "b", pixel: (x, y) => [(47 - x) * 5, 240 - y * 5, 220] })
      const same = yield* Sameness.measurePngs(a, a)
      const diff = yield* Sameness.measurePngs(a, b)
      assert.isAtLeast(same.layout, 0.999)
      assert.isBelow(same.colour, 0.001)
      assert.isBelow(diff.layout, 0)
      assert.isAbove(diff.colour, 20)
    })
  )

  it.effect("Stage 1 runs text-only coverage & consistency checks with no GPU calls", () =>
    Effect.gen(function* () {
      const counts = yield* Ref.make(zero)
      const v1 = Skills.krea2
      const v2 = skillVersion("2", "\nAlways add gulls.")
      const outcome = yield* Benchmark.runTextChecks({
        ideas: smallIdeas,
        ways: Benchmark.versions([v1, v2], DeepSeek.writer),
        judge: DeepSeek.judge
      }).pipe(withLayer(Layer.mergeAll(fakeDeepSeekLayer(counts), Eval.layerMemory)))

      const made = yield* Ref.get(counts)
      assert.strictEqual(made.pictures, 0)
      assert.strictEqual(made.textsInComfy, 0)
      assert.strictEqual(made.textsAtDeepSeek, 32)
      assert.strictEqual(made.looks, 32)
      const comp = Option.getOrThrow(Array.head(outcome.comparisons))
      assert.isTrue(Compare.Comparison.guards.Numbers(comp.coverage))
      if (Compare.Comparison.guards.Numbers(comp.coverage)) {
        assert.strictEqual(comp.coverage.verdict, "higher")
      }
    })
  )

  it.effect(
    "Stage 2 caches by instruction words (not version number), measures variety, and exports/scores blind pairs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const counts = yield* Ref.make(zero)
        const measure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.gen(function* () {
            yield* Ref.set(counts, zero)
            const value = yield* effect
            return { value, made: yield* Ref.get(counts) }
          })

        const services = yield* Layer.build(
          Layer.mergeAll(fakeComfyLayer(counts), fakeDeepSeekLayer(counts), Eval.layerMemory)
        )

        const v1 = Skills.krea2
        const v2SameWords = skillVersion("2")
        const v2NewLine = skillVersion("2", "\nAlways add gulls.")

        const first = yield* measure(
          Benchmark.runPictures({
            model: "krea-2",
            ideas: smallIdeas,
            ways: Benchmark.againstBaseline({
              model: "krea-2",
              baselineInstructions: "ComfyUI baseline instructions",
              skill: v1,
              writerModel: DeepSeek.writer
            }),
            judge: DeepSeek.judge
          })
        ).pipe(Effect.provide(services))
        // Baseline shares one text per idea (8 comfy texts), skill writes one per picture (16 deepseek texts), 32 pictures + 32 judge calls.
        assert.deepStrictEqual(first.made, { textsInComfy: 8, textsAtDeepSeek: 16, pictures: 32, looks: 32 })

        // Raising metadata.version without changing instructions hits cache completely.
        const onlyVersionBump = yield* measure(
          Benchmark.runPictures({
            model: "krea-2",
            ideas: smallIdeas,
            ways: Benchmark.versions([v1, v2SameWords], DeepSeek.writer),
            judge: DeepSeek.judge
          })
        ).pipe(Effect.provide(services))
        assert.deepStrictEqual(onlyVersionBump.made, zero)

        // Adding one line reruns ONLY the changed skill (16 texts, 16 pictures, 16 judge calls), and wins on both `shows` and variety.
        const climbed = yield* measure(
          Benchmark.runPictures({
            model: "krea-2",
            ideas: smallIdeas,
            ways: Benchmark.versions([v1, v2NewLine], DeepSeek.writer),
            judge: DeepSeek.judge
          })
        ).pipe(Effect.provide(services))
        assert.deepStrictEqual(climbed.made, { textsInComfy: 0, textsAtDeepSeek: 16, pictures: 16, looks: 16 })
        const comp = Option.getOrThrow(Array.head(climbed.value.comparisons))
        assert.isTrue(Compare.Comparison.guards.Numbers(comp.shows))
        if (Compare.Comparison.guards.Numbers(comp.shows)) {
          assert.strictEqual(comp.shows.verdict, "higher")
        }
        const varComp = Option.getOrThrow(Array.head(climbed.value.variety))
        assert.strictEqual(varComp.layout.verdict, "lower")
        assert.strictEqual(varComp.colour.verdict, "higher")

        // Export blind A/B review pairs and verify unblinding recovers candidate wins.
        const outDir = yield* fs.makeTempDirectoryScoped()
        const requests = Record.fromEntries(Array.map(smallIdeas, (idea) => [idea.id, idea.prompt] as const))
        const exported = yield* BlindPairs.exportBlindReview({
          report: climbed.value.report,
          requests,
          baseline: "krea-2@1",
          candidate: "krea-2@2",
          outDir,
          seed: 7
        }).pipe(Effect.provide(services))
        assert.strictEqual(exported.key.entries.length, 16)
        const html = yield* fs.readFileString(exported.htmlPath)
        assert.notInclude(html, "krea-2@1")
        assert.notInclude(html, "krea-2@2")

        const votes: BlindPairs.Votes = Record.fromEntries(
          Array.map(
            exported.key.entries,
            (entry) => [entry.pairId, entry.left === "candidate" ? "left" : "right"] as const
          )
        )
        const scored = BlindPairs.scoreVotes(exported.key, votes)
        assert.strictEqual(scored.wins.candidate, 16)
        assert.strictEqual(scored.wins.baseline, 0)
        assert.strictEqual(scored.comparison.verdict, "higher")
      }).pipe(Effect.scoped)
  )

  it.effect("calibrates a swappable DecisionModel judge against human reference answers", () =>
    Effect.gen(function* () {
      const counts = yield* Ref.make(zero)
      const mockDecision = Model.make(
        "openai",
        "gpt-6-luna",
        Layer.effect(
          DecisionModel.DecisionModel,
          DecisionModel.make({
            supportsImages: true,
            decide: ({ state }) => {
              const text = Formatter.formatJson(state)
              return Effect.succeed({
                answers: {
                  check: { _tag: "Probability" as const, probability: String.includes(text, "three hands") ? 0 : 1 }
                },
                usage: { inputTokens: 10, outputTokens: 2 }
              })
            }
          })
        )
      )

      const calibration = yield* Benchmark.calibrateJudge(
        [
          {
            id: "waltz-bad",
            request: "A couple waltzing.",
            rewrittenPrompt: "The man has three hands on her back and shoulder.",
            statement: "physically and spatially consistent",
            expected: false
          },
          {
            id: "waltz-good",
            request: "A couple waltzing.",
            rewrittenPrompt: "His right hand rests on her back and their left hands are joined.",
            statement: "physically and spatially consistent",
            expected: true
          }
        ],
        mockDecision
      ).pipe(withLayer(Layer.mergeAll(fakeDeepSeekLayer(counts), Eval.layerMemory)))

      assert.strictEqual(calibration.total, 2)
      assert.strictEqual(calibration.agreed, 2)
      assert.strictEqual(calibration.agreement, 1)
      assert.strictEqual(calibration.falsePositives, 0)
      assert.strictEqual(calibration.falseNegatives, 0)
    })
  )
})
