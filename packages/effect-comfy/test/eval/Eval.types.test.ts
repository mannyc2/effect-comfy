import { assert, expectTypeOf, it } from "@effect/vitest"
import { Array, Context, Effect, Schema } from "effect"
import { Compare, Eval, type EvalError, type Report, Scorer, Step } from "../../src/eval/index.ts"

class Writer extends Context.Service<Writer, string>()("effect-comfy/test/eval/types/Writer") {}
class Reader extends Context.Service<Reader, number>()("effect-comfy/test/eval/types/Reader") {}

const write = Step.make("write", {
  version: 1,
  payload: { style: Schema.String, request: Schema.String },
  success: Schema.Struct({ positive: Schema.String }),
  run: ({ request, style }) => Effect.map(Writer, (writer) => ({ positive: `${writer} ${style} ${request}` }))
})

const parts = {
  name: "writers",
  cases: [{ id: "c0", request: "a cat" }],
  arms: { v8: { style: "long" }, v9: { style: "short" } },
  trials: [{ id: "1", seed: 1 }]
}

const writers = Eval.make({
  ...parts,
  run: Effect.fnUntraced(function* (cell) {
    return yield* write({ style: cell.arm.style, request: cell.case.request })
  })
})

const judge = Scorer.make("judged", (text: string) => Effect.map(Reader, (reader) => text.length / reader))

const plain = () => Eval.run(writers, { scorers: [Scorer.make("one", () => 1)] })

const judged = () =>
  Eval.run(writers, {
    headline: "a.judged",
    scorers: [
      Scorer.make("words", (cell) => cell.output.positive.length),
      Scorer.mapInput(Scorer.prefix(judge, "a."), (cell) => cell.output.positive)
    ]
  })

const verdict = Scorer.grade(
  "verdict",
  (text: string) => Effect.map(Reader, (reader) => ({ length: text.length / reader, faults: ["blurry"] })),
  { scores: { length: ({ length }) => length, sharp: ({ faults }) => !Array.contains(faults, "blurry") } }
)

const graded = () =>
  Eval.run(writers, {
    headline: "second.sharp",
    scorers: [
      Scorer.make("words", (cell) => cell.output.positive.length),
      Scorer.grade("style", (cell) => Effect.succeed(cell.arm.style), {
        scores: { short: (style) => style === "short" }
      }),
      Scorer.mapInput(Scorer.prefix(verdict, "second."), (cell) => cell.output.positive)
    ]
  })

it("a cell has the grade of each scorer that gives one, and none of the others", () => {
  type Ended = Effect.Success<ReturnType<typeof graded>>["cells"][number]
  expectTypeOf<Ended["grades"]["style"]>().toEqualTypeOf<string | undefined>()
  expectTypeOf<Ended["grades"]["second.verdict"]>().toEqualTypeOf<
    { length: number; faults: Array<string> } | undefined
  >()
  expectTypeOf<keyof Ended["grades"]>().toEqualTypeOf<"style" | "second.verdict">()
  expectTypeOf<keyof Effect.Success<ReturnType<typeof judged>>["cells"][number]["grades"]>().toEqualTypeOf<never>()
  expectTypeOf<Effect.Services<ReturnType<typeof graded>>>().toEqualTypeOf<Writer | Reader | Step.StepCache>()
  expectTypeOf<keyof Effect.Success<ReturnType<typeof graded>>["report"]["scores"]>().toEqualTypeOf<
    "words" | "short" | "second.length" | "second.sharp"
  >()
})

it("an eval needs what its steps and scorers need, and only fails with a StoreError", () => {
  expectTypeOf<Effect.Services<ReturnType<typeof plain>>>().toEqualTypeOf<Writer | Step.StepCache>()
  expectTypeOf<Effect.Error<ReturnType<typeof plain>>>().toEqualTypeOf<EvalError.StoreError>()
  expectTypeOf<Effect.Services<ReturnType<typeof judged>>>().toEqualTypeOf<Writer | Reader | Step.StepCache>()
  expectTypeOf<Effect.Success<ReturnType<typeof judged>>["report"]>().toEqualTypeOf<
    Report.Report<"v8" | "v9", "words" | "a.judged">
  >()
})

it("mistakes that would only show in the results do not compile", () => {
  const mistakes = [
    () =>
      Eval.make({
        ...parts,
        run: Effect.fnUntraced(function* (cell) {
          // @ts-expect-error the case has no `reqest`
          return yield* write({ style: cell.arm.style, request: cell.case.reqest })
        })
      }),
    () =>
      Eval.make({
        ...parts,
        run: Effect.fnUntraced(function* (cell) {
          // @ts-expect-error the arm has no `stile`
          return yield* write({ style: cell.arm.stile, request: cell.case.request })
        })
      }),
    // @ts-expect-error the output has no `positve`
    () => Eval.run(writers, { scorers: [Scorer.make("words", (cell) => (cell.output.positve === "" ? 0 : 1))] }),
    // @ts-expect-error a text is not a score: `Scorer.label` makes a label of it
    () => Scorer.make("text", (cell: { readonly positive: string }) => cell.positive),
    // @ts-expect-error no scorer gives `word`
    () => Eval.run(writers, { headline: "word", scorers: [Scorer.make("words", () => 1)] }),
    // @ts-expect-error the step must be told which style
    () => write({ request: "a cat" }),
    // @ts-expect-error the report has no arm `v7`
    (report: Report.Report<"v8" | "v9", "words">) => Compare.arms(report, "v7", "v9", "words")
  ]
  assert.strictEqual(Array.length(mistakes), 7)
})
