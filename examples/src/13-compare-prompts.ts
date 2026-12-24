/**
 * An eval: does a new system message for your prompt writer make better
 * pictures?
 *
 * A language model turns each request into the text ComfyUI paints. This
 * writes and paints every request with two system messages, twice each, has a
 * second model judge each picture against the request, and says which message
 * did better and how sure that is.
 *
 *   OPENAI_API_KEY=... bun run example examples/src/13-compare-prompts.ts
 *
 * Every text, picture and grade is kept in `evals.db`, by a hash of what made
 * it, so running it again makes only what is missing:
 *
 * - after a stop, or a cell that failed, it goes on from there;
 * - with one system message changed, it writes and paints for that one;
 * - with the rubric changed, it only judges, and ComfyUI can be off.
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 * `effect-comfy/eval` is not in the published package yet.
 */
import { OpenAiClient, OpenAiDecisionModel, OpenAiLanguageModel } from "@effect/ai-openai"
import { NodeRuntime, NodeSocket } from "@effect/platform-node"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { Array, Config, Console, Effect, Layer, Schema, String } from "effect"
import { Decision, type DecisionModel, LanguageModel, Model, Prompt } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { KeyValueStore } from "effect/persistence"
import { ComfyClient } from "effect-comfy"
import { Artifact, ComfyEval, Compare, Eval, Scorer, Step } from "effect-comfy/eval"
import type { ApiWorkflow } from "effect-comfy/workflow"

const paint = (text: string, seed: number): ApiWorkflow.ApiWorkflow => ({
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "v1-5-pruned-emaonly.safetensors" } },
  "6": { class_type: "CLIPTextEncode", inputs: { text, clip: ["4", 1] } },
  "7": { class_type: "CLIPTextEncode", inputs: { text: "blurry", clip: ["4", 1] } },
  "5": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
  "3": {
    class_type: "KSampler",
    inputs: {
      seed,
      steps: 20,
      cfg: 7,
      sampler_name: "euler",
      scheduler: "normal",
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      negative: ["7", 0],
      latent_image: ["5", 0]
    }
  },
  "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
  "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "eval" } }
})

// -----------------------------------------------------------------------------
// What is compared
// -----------------------------------------------------------------------------

// Six is the fewest a comparison can say anything about. More find smaller differences.
const requests = [
  "a lighthouse in a storm",
  "two cats asleep on a red sofa",
  "a bicycle leaning on a yellow wall",
  "an empty diner at night",
  "a child flying a kite on a beach",
  "three pears on a wooden table",
  "a tram crossing a snowy bridge",
  "an old man mending a fishing net"
]

const system = (content: string) => Prompt.make([{ role: "system", content }])

const Written = Schema.Struct({ positive: Schema.String })

// A step runs once for each payload, so what its result depends on goes in
// there: the whole prompt, system message included, and the model's name.
const write = Step.make("write", {
  version: 1,
  payload: { model: Schema.String, prompt: Prompt.Prompt },
  success: Written,
  run: ({ prompt }) =>
    Effect.map(LanguageModel.generateObject({ prompt, schema: Written }), (response) => response.value)
})

const writers = Eval.make({
  name: "writers",
  cases: Array.map(requests, (request) => ({ id: request, request })),
  arms: {
    plain: system("Write a prompt for an image model that paints the request."),
    detailed: system(
      "Write a prompt for an image model that paints the request. Name everything the request names, " +
        "then the setting, the light and the medium, in at most 40 words."
    )
  },
  // Both pictures of a case are of one text: only the seed differs.
  trials: [
    { id: "1", seed: 1 },
    { id: "2", seed: 2 }
  ],
  run: Effect.fnUntraced(function* ({ arm, case: { request }, trial }) {
    const { positive } = yield* write({ model: yield* Model.ModelName, prompt: Prompt.concat(arm, request) })
    const image = yield* ComfyEval.image(yield* ComfyEval.render(paint(positive, trial.seed)))
    return { positive, image }
  })
})

// The judge is shown the request and not the written text, by which a writer
// that asks for less would do better.
const rubric = Decision.make({
  input: Schema.Struct({ request: Schema.String, image: Artifact.Image }),
  decisions: {
    adherence: Decision.probability({ instructions: "The image shows everything the request asks for" })
  }
})

/** Compares the two writers, by the judge given. Exported so the example's test runs it. */
export const compareWriters = Effect.fnUntraced(function* <Provider, R>(
  judge: Model.Model<Provider, DecisionModel.DecisionModel, R>
) {
  const { report } = yield* Eval.run(writers, {
    headline: "adherence",
    scorers: [
      Scorer.mapInput(Scorer.decision(rubric, { model: judge }), (cell) => ({
        request: cell.case.request,
        image: cell.output.image
      })),
      Scorer.make("words", (cell) => String.split(cell.output.positive, " ").length)
    ]
  })
  return {
    adherence: Compare.arms(report, "plain", "detailed", "adherence"),
    words: Compare.arms(report, "plain", "detailed", "words")
  }
})

export const program = Effect.gen(function* () {
  const { adherence, words } = yield* compareWriters(OpenAiDecisionModel.model("gpt-6-luna"))
  yield* Console.log(`Adherence, plain to detailed:\n${Compare.format(adherence)}\n`)
  yield* Console.log(`Words, plain to detailed:\n${Compare.format(words)}`)
})

// -----------------------------------------------------------------------------
// Wiring: who writes, and where results are kept.
// -----------------------------------------------------------------------------

const OpenAiLive = OpenAiClient.layerConfig({ apiKey: Config.Redacted("OPENAI_API_KEY") }).pipe(
  Layer.provide(FetchHttpClient.layer)
)

const WriterLive = OpenAiLanguageModel.model("gpt-6-luna").pipe(Layer.provideMerge(OpenAiLive))

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

/** Keeps what an eval makes in a SQLite file. */
export const keptIn = (filename: string) =>
  Eval.layer.pipe(Layer.provide(KeyValueStore.layerSql()), Layer.provide(SqliteClient.layer({ filename })))

if (import.meta.main) {
  program.pipe(Effect.provide([WriterLive, ComfyLive, keptIn("evals.db")]), NodeRuntime.runMain)
}
