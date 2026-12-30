/**
 * Benchmarks prompt-writing skills (`effect-comfy/skills` or local `SKILL.md`
 * files) on top of `effect-comfy/eval`.
 *
 * Stage 1 (no GPU — checks prompt coverage and consistency):
 *   DEEPSEEK_API_KEY=... bun run example examples/src/16-benchmark-skills.ts \
 *     --model krea-2 --stage text --skill skills/krea-2/SKILL.md --skill ./krea-2-v2/SKILL.md
 *
 * Stage 2 (renders 2 pictures per idea, scores against checklists with a
 * vision judge that never sees the rewritten text, measures trial-to-trial
 * variety, and optionally writes blind A/B review pairs):
 *   DEEPSEEK_API_KEY=... COMFYUI_URL=http://127.0.0.1:8188 \
 *     bun run example examples/src/16-benchmark-skills.ts \
 *     --model krea-2 --stage full --skill skills/krea-2/SKILL.md --skill ./krea-2-v2/SKILL.md \
 *     --blind-out ./blind-review
 *
 * Pass `--ideas /path/to/hidden-ideas.json` to run against a private hidden
 * split kept outside the repository. Pass `--judge openai` with `OPENAI_API_KEY`
 * to swap DeepSeek's judge for OpenAI's Decisions API (`gpt-6-luna`).
 */
import { OpenAiClient as OfficialOpenAiClient, OpenAiDecisionModel } from "@effect/ai-openai"
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { Array, Config, Console, Effect, FileSystem, Layer, Option, Record } from "effect"
import { type DecisionModel, type Model, Skill } from "effect/ai"
import { Command, Flag } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import { KeyValueStore } from "effect/persistence"
import { ComfyClient } from "effect-comfy"
import { Compare, Eval } from "effect-comfy/eval"
import * as Skills from "effect-comfy/skills"
import * as Benchmark from "./prompt-bench/Benchmark.ts"
import * as BlindPairs from "./prompt-bench/BlindPairs.ts"
import * as DeepSeek from "./prompt-bench/DeepSeek.ts"
import { type Idea, loadIdeas, loadPublicIdeas } from "./prompt-bench/Ideas.ts"
import { ModelId, models } from "./prompt-bench/Models.ts"

const loadSkillFile = Effect.fnUntraced(function* (spec: string) {
  const bundled = Skills.byName(spec)
  if (Option.isSome(bundled)) {
    return bundled.value
  }
  const fs = yield* FileSystem.FileSystem
  const markdown = yield* fs.readFileString(spec)
  return yield* Skill.fromFiles({ "SKILL.md": markdown })
})

/** Keeps eval steps, artifacts, and judge answers in a SQLite file. */
export const keptIn = (filename: string) =>
  Eval.layer.pipe(Layer.provide(KeyValueStore.layerSql()), Layer.provide(SqliteClient.layer({ filename })))

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

const OpenAiJudgeLive = OfficialOpenAiClient.layerConfig({ apiKey: Config.Redacted("OPENAI_API_KEY") }).pipe(
  Layer.provide(FetchHttpClient.layer)
)

const withServices =
  <ROut, ELayer, RIn>(layer: Layer.Layer<ROut, ELayer, RIn>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.scoped(Effect.flatMap(Layer.build(layer), (services) => Effect.provide(effect, services)))

const runSelected = Effect.fnUntraced(function* <RW, Provider, RJ>(options: {
  readonly stage: "text" | "full"
  readonly model: ModelId
  readonly ideas: ReadonlyArray<Idea>
  readonly ways: Readonly<Record<string, Benchmark.Way<RW>>>
  readonly judge: Model.Model<Provider, DecisionModel.DecisionModel, RJ>
  readonly blindOut: Option.Option<string>
}) {
  if (options.stage === "text") {
    const outcome = yield* Benchmark.runTextChecks({
      ideas: options.ideas,
      ways: options.ways,
      judge: options.judge
    })
    for (const pair of outcome.comparisons) {
      yield* Console.log(`\n${pair.before} -> ${pair.after} (textScore):\n${Compare.format(pair.textScore)}`)
      yield* Console.log(`\n${pair.before} -> ${pair.after} (coverage):\n${Compare.format(pair.coverage)}`)
    }
    return
  }

  const outcome = yield* Benchmark.runPictures({
    model: options.model,
    ideas: options.ideas,
    ways: options.ways,
    judge: options.judge
  })
  if (Option.isSome(options.blindOut) && outcome.report.arms.length >= 2) {
    const baselineArm = Option.getOrThrow(Array.head(outcome.report.arms))
    const candidateArm = Option.getOrThrow(Array.last(outcome.report.arms))
    const requests = Record.fromEntries(Array.map(options.ideas, (idea) => [idea.id, idea.prompt] as const))
    const exported = yield* BlindPairs.exportBlindReview({
      report: outcome.report,
      requests,
      baseline: baselineArm,
      candidate: candidateArm,
      outDir: options.blindOut.value
    })
    yield* Console.log(`Wrote blind review (${exported.key.entries.length} pairs): ${exported.htmlPath}`)
  }
  for (const pair of outcome.comparisons) {
    yield* Console.log(`\n${pair.before} -> ${pair.after} (shows):\n${Compare.format(pair.shows)}`)
  }
  for (const v of outcome.variety) {
    yield* Console.log(
      `\n${v.before} -> ${v.after} (layout sameness, lower = more varied):\n${Compare.format(v.layout)}`
    )
    yield* Console.log(
      `\n${v.before} -> ${v.after} (colour distance, higher = more varied):\n${Compare.format(v.colour)}`
    )
  }
})

const cli = Command.make(
  "benchmark-skills",
  {
    model: Flag.Literals("model", ModelId.literals).pipe(
      Flag.withDefault("krea-2"),
      Flag.withDescription("Target picture model (krea-2, moss-image, flux-3-klein, qwen-image-2-1)")
    ),
    stage: Flag.Literals("stage", ["text", "full"]).pipe(
      Flag.withDefault("text"),
      Flag.withDescription("text (no GPU, checks prompts) or full (renders pictures, vision judge, variety)")
    ),
    skills: Flag.String("skill").pipe(
      Flag.between(0, 10),
      Flag.withDescription("Bundled skill name or SKILL.md path to compare (repeat to compare versions)")
    ),
    baseline: Flag.File("baseline").pipe(
      Flag.withDescription("Optional file with ComfyUI's own template system prompt to compare against"),
      Flag.optional
    ),
    ideas: Flag.File("ideas").pipe(
      Flag.withDescription("JSON file of benchmark ideas (defaults to the 50 public ideas)"),
      Flag.optional
    ),
    limit: Flag.Int("limit").pipe(
      Flag.withDescription("Run only the first N ideas (useful for a quick smoke check)"),
      Flag.optional
    ),
    judge: Flag.Literals("judge", ["deepseek", "openai"]).pipe(
      Flag.withDefault("deepseek"),
      Flag.withDescription("Judge model: deepseek (V4.1 Flash via DecisionModel) or openai (gpt-6-luna Decisions API)")
    ),
    db: Flag.File("db").pipe(
      Flag.withDefault("prompt-bench.db"),
      Flag.withDescription("SQLite cache file for steps, pictures, and judge answers")
    ),
    blindOut: Flag.Directory("blind-out").pipe(
      Flag.withDescription("Directory to write blind A/B review HTML + separate key.json (full stage)"),
      Flag.optional
    )
  },
  Effect.fnUntraced(function* (input) {
    const fs = yield* FileSystem.FileSystem
    const allIdeas = Option.isSome(input.ideas) ? yield* loadIdeas(input.ideas.value) : yield* loadPublicIdeas
    const ideas = Option.isSome(input.limit) ? Array.take(allIdeas, input.limit.value) : allIdeas
    const selected = Array.isReadonlyArrayNonEmpty(input.skills)
      ? yield* Effect.forEach(input.skills, (spec) => loadSkillFile(spec))
      : [models[input.model].skill]

    const ways = Option.isSome(input.baseline)
      ? Benchmark.againstBaseline({
          model: input.model,
          baselineInstructions: yield* fs.readFileString(input.baseline.value),
          skill: Option.getOrThrow(Array.head(selected)),
          writerModel: DeepSeek.writer
        })
      : Benchmark.versions(selected, DeepSeek.writer)

    const store = keptIn(input.db)

    if (input.judge === "openai") {
      yield* withServices(Layer.mergeAll(DeepSeek.client, ComfyLive, OpenAiJudgeLive, store))(
        runSelected({
          stage: input.stage,
          model: input.model,
          ideas,
          ways,
          judge: OpenAiDecisionModel.model("gpt-6-luna"),
          blindOut: input.blindOut
        })
      )
      return
    }

    yield* withServices(Layer.mergeAll(DeepSeek.client, ComfyLive, store))(
      runSelected({
        stage: input.stage,
        model: input.model,
        ideas,
        ways,
        judge: DeepSeek.judge,
        blindOut: input.blindOut
      })
    )
  })
).pipe(Command.withDescription("Benchmark prompt-writing skills across versions or against ComfyUI's rewriter."))

export const run = Command.runWith(cli, { version: "0.0.13" })

if (import.meta.main) {
  run(process.argv.slice(2)).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
}
