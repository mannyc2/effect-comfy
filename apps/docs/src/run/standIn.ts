/**
 * A ComfyUI that this page plays itself: the library's own fake one, which
 * takes as long over each node as the recipe's estimate says. It has no model.
 * What comes out is the recipe's own picture, or, once you change something,
 * one that the site's painter makes of your prompt.
 */
import { Array, Context, Duration, Effect, Equal, Layer, Option, Predicate, Record, Ref, Stream, String } from "effect"
import { HttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import type { ApiWorkflow } from "effect-comfy/workflow"
import { type Options, Painter, layer as painterLayer } from "../painter/Painter.ts"
import { understand } from "../painter/Words.ts"
import { follow, Pictures } from "./follow.ts"
import type { Plan, Subject } from "./Heard.ts"
import { fillWithNoise, paintOnItsWay } from "./noise.ts"

/** A picture that can be had at any stage of its way out of the noise. */
interface Making {
  readonly by: "recipe" | "painter" | "chance"
  readonly at: (share: number) => Effect.Effect<Uint8Array>
  readonly whole: Effect.Effect<Uint8Array>
}

// About as large as what ComfyUI sends.
const longest = 384
const mostPreviews = 24
const file = { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" } as const

const bytesOf = (blob: Blob) =>
  Effect.map(
    Effect.promise(() => blob.arrayBuffer()),
    (buffer) => new Uint8Array(buffer)
  )

/** The recipe's own picture. */
const shown = Effect.fnUntraced(function* (client: HttpClient.HttpClient, href: string) {
  const response = yield* client.get(href)
  const bytes = new Uint8Array(yield* response.arrayBuffer)
  const picture = yield* Effect.promise(() => createImageBitmap(new Blob([bytes])))
  const scale = Math.min(1, longest / 2 / Math.max(picture.width, picture.height))
  const [width, height] = [Math.round(picture.width * scale), Math.round(picture.height * scale)]
  const [sheet, noise] = [new OffscreenCanvas(width, height), new OffscreenCanvas(width, height)]
  const rough = new OffscreenCanvas(1, 1)
  const [context, grain] = [sheet.getContext("2d"), noise.getContext("2d")]
  if (grain !== null) {
    fillWithNoise(grain, width, height)
  }
  const making: Making = {
    by: "recipe",
    whole: Effect.succeed(bytes),
    at: (share) =>
      Effect.flatMap(
        Effect.promise(() => {
          if (context !== null) {
            paintOnItsWay(context, { picture, noise, rough, width, height }, share)
          }
          return sheet.convertToBlob({ type: "image/jpeg", quality: 0.9 })
        }),
        (blob) => bytesOf(blob)
      )
  }
  return making
})

/** What the painter makes of a prompt. If there is another picture to show, it has to know something in it. */
const painted = Effect.fnUntraced(function* (painter: Painter["Service"], subject: Subject, isAlone: boolean) {
  const at = (step: number, options: Options) => painter.paint({ ...subject, step }, options)
  const knows = Array.isReadonlyArrayNonEmpty(understand(subject.prompt).words)
  if (!knows && !isAlone) {
    return Option.none<Making>()
  }
  // The first one takes the GPU up, and shows whether there is one to paint with.
  const whole = yield* Effect.option(at(subject.steps, { format: "png" }))
  return Option.map(whole, (bytes): Making => ({
    by: knows ? "painter" : "chance",
    whole: Effect.succeed(bytes),
    at: (share) => Effect.orDie(at(Math.round(share * subject.steps), { format: "jpeg", longest }))
  }))
})

/** Each stage of it is made once, since a run can go on from many moments. */
const remembering = (making: Making): Making => {
  const known = new Map<number, Uint8Array>()
  return {
    ...making,
    at: (share) =>
      Effect.suspend(() => {
        const image = known.get(share)
        return image === undefined
          ? Effect.tap(making.at(share), (made) => Effect.sync(() => known.set(share, made)))
          : Effect.succeed(image)
      })
  }
}

const outcomeOf = Effect.fnUntraced(function* (plan: Plan, making: Option.Option<Making>) {
  const { fails, from: start, rate, recording, result } = plan
  const lasting = (seconds: number) => Duration.seconds(seconds / rate)
  const [all, stretches] = Array.mapAccum(recording.spans, 0, (before, span, index) => [
    before + span.steps,
    {
      ...span,
      before,
      passed: index < start.over ? span.steps : index === start.over ? start.step : 0,
      isPast: index < start.over
    }
  ])
  const every = Math.max(1, Math.ceil(all / mostPreviews))
  const sampled = Array.filter(stretches, ({ steps }) => steps > 0)
  const progress = yield* Effect.forEach(sampled, ({ before, from, node, passed, steps, to }) =>
    Effect.map(
      Effect.forEach(Array.range(1, steps), (value) => {
        const isPast = value <= passed
        const step = { value, max: steps, takes: lasting(isPast ? 0 : (to - from) / steps) }
        const done = before + value
        return Option.match(
          Option.filter(making, () => !isPast && (done % every === 0 || done === all)),
          {
            onNone: () => Effect.succeed(step),
            onSome: ({ at }) =>
              Effect.map(at(done / all), (image) => ({ ...step, preview: { format: "jpeg" as const, image } }))
          }
        )
      }),
      (each) => [node, each] as const
    )
  )
  const takes = Record.fromEntries(
    Array.map(
      Array.filter(stretches, ({ steps }) => steps === 0),
      ({ from, isPast, node, to }) => [node, lasting(isPast ? 0 : to - from)] as const
    )
  )
  const runs = { takes, progress: Record.fromEntries(progress), cached: recording.kept }
  if (fails !== null) {
    const { Fail } = FakeComfy.Outcome.cases
    const first = Option.map(
      Array.findFirst(sampled, ({ node }) => node === fails.node),
      ({ from, passed, steps, to }) => ({ [fails.node]: lasting(passed > 0 ? 0 : (to - from) / steps) })
    )
    return Fail.make({
      ...runs,
      // It raises before the first step is done.
      progress: Record.remove(runs.progress, fails.node),
      takes: { ...takes, ...Option.getOrElse(first, () => ({})) },
      nodeId: fails.node,
      exceptionType: "torch.OutOfMemoryError",
      message: fails.message
    })
  }
  const whole = yield* Option.match(making, {
    onNone: () => Effect.succeedNone,
    onSome: (each) => Effect.asSome(each.whole)
  })
  return FakeComfy.Outcome.cases.Succeed.make({
    ...runs,
    ...(result !== null &&
      Option.isSome(whole) && { outputs: { [result]: { images: [file] } }, files: [{ file, bytes: whole.value }] })
  })
})

/** The files that a workflow reads. ComfyUI refuses one whose files it doesn't have. */
const filesOf = (workflow: ApiWorkflow.ApiWorkflow): ReadonlyArray<FakeComfy.StoredFile> =>
  Array.flatMap(Record.values(workflow), ({ class_type: classType, inputs }) =>
    String.startsWith(classType, "Load")
      ? Array.map(
          Array.filter(Record.values(inputs), (each) => Predicate.isString(each)),
          (filename) => ({
            file: { filename, subfolder: "", type: "input" as const },
            bytes: new Uint8Array()
          })
        )
      : []
  )

/** Gives what runs a plan. */
export const start = Effect.gen(function* () {
  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
  const painter = Context.get(yield* Layer.build(painterLayer), Painter)
  const pictures = yield* Layer.build(Pictures.layer)
  const madeFor = Effect.fnUntraced(function* ({ paint, picture }: Pick<Plan, "paint" | "picture">) {
    const mine = paint === null ? Option.none<Making>() : yield* painted(painter, paint, picture === null)
    return Option.isSome(mine) || picture === null ? mine : yield* Effect.option(shown(client, picture))
  })
  const last = yield* Ref.make(Option.none<{ readonly of: Pick<Plan, "paint" | "picture">; readonly making: Making }>())
  const makingOf = Effect.fnUntraced(function* ({ paint, picture }: Plan) {
    const of = { paint, picture }
    const known = Option.filter(yield* Ref.get(last), (each) => Equal.equals(each.of, of))
    if (Option.isSome(known)) {
      return Option.some(known.value.making)
    }
    const making = Option.map(yield* madeFor(of), (each) => remembering(each))
    yield* Ref.set(
      last,
      Option.map(making, (each) => ({ of, making: each }))
    )
    return making
  })
  return (plan: Plan) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const making = yield* makingOf(plan)
        const outcome = yield* outcomeOf(plan, making)
        const comfy = yield* Layer.build(
          FakeComfy.layerClientWith({ files: filesOf(plan.workflow), onPrompt: () => Effect.succeed(outcome) })
        )
        const by = Option.match(making, { onNone: () => "recipe" as const, onSome: (each) => each.by })
        return follow(Context.get(comfy, ComfyClient.ComfyClient), plan.workflow, { by, isTimed: false })
      })
    ).pipe(Stream.provideContext(pictures))
})
