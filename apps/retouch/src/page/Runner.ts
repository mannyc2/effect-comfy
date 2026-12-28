/**
 * Runs a try on ComfyUI, and says how it goes until it is laid into the photo.
 *
 * @since 0.0.0
 */
import { Array, Clock, Context, Deferred, Effect, Layer, Option, Schedule, Schema, Stream } from "effect"
import { UiSchema } from "effect/ui"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { RunRecorder, RunRecords } from "effect-comfy/records"
import type { Setup } from "../Recipe.ts"
import type { Laid, Surface } from "./Bench.ts"
import { makeMemory } from "./memory.ts"
import { Box } from "./Stage.ts"
import { Studio } from "./Studio.ts"
import { NoPicture, Trouble, troubleOf } from "./trouble.ts"

const Spot = Schema.Struct({ ...Box.fields, pixels: Schema.Finite, strength: Schema.Finite })

/**
 * What a try changed, as the page keeps it. `Bench.Laid` says what each number is.
 *
 * @since 0.0.0
 * @category models
 */
export const Facts = Schema.Struct({
  around: Schema.Struct({
    pixels: Schema.Finite,
    different: Schema.Finite,
    most: Schema.Finite,
    reach: Schema.Finite
  }),
  elsewhere: Schema.Array(Spot),
  same: Schema.Finite,
  moved: Schema.Array(Spot),
  seam: Schema.NullOr(Spot)
})

/**
 * @since 0.0.0
 * @category models
 */
export type Facts = typeof Facts.Type

/**
 * How far a try is.
 *
 * - `Sending`: the photo and the part are on their way to ComfyUI.
 * - `Waiting`: another try comes first, or with `others` somebody else's work in ComfyUI.
 * - `Loading`: ComfyUI works, and has drawn nothing yet: it reads the photo or loads its model.
 * - `Drawing`: `share` of the way, with about `left` ms to go once it is known how fast this goes.
 * - `Ready`: laid into the photo, after `ms` of work.
 *
 * @since 0.0.0
 * @category models
 */
export const Progress = UiSchema.TaggedEnum({
  Sending: {},
  Waiting: { others: Schema.Boolean },
  Loading: {},
  Drawing: { share: Schema.Finite, left: Schema.NullOr(Schema.Finite) },
  Ready: { facts: Facts, ms: Schema.Finite },
  Failed: { trouble: Trouble }
})

/**
 * @since 0.0.0
 * @category models
 */
export type Progress = typeof Progress.Type

/**
 * What to try.
 *
 * @since 0.0.0
 * @category models
 */
export interface Ask {
  readonly id: string
  readonly words: string
  readonly seed: number
  readonly surface: Surface
}

/**
 * A try that took long, and why: `says` fits behind its name.
 *
 * @since 0.0.0
 * @category models
 */
export const Slow = Schema.Struct({ id: Schema.String, says: Schema.String })

/**
 * @since 0.0.0
 * @category models
 */
export type Slow = typeof Slow.Type

/**
 * Gives the pictures of a laid try to the studio, and its facts to the page.
 *
 * @since 0.0.0
 * @category running
 */
export const holdLaid = Effect.fnUntraced(function* (studio: Studio["Service"], id: string, laid: Laid) {
  const { changed, patch, ...facts } = laid
  yield* studio.hold(`patch:${id}`, patch)
  yield* studio.hold(`changed:${id}`, changed)
  return facts satisfies Facts
})

/**
 * Runs tries with the workflow the app was started with. A stream that is
 * stopped takes its try off ComfyUI.
 *
 * @since 0.0.0
 * @category services
 */
export class Runner extends Context.Service<
  Runner,
  {
    readonly run: (ask: Ask) => Stream.Stream<Progress>
    /** The tries so far that took long for a reason that the others tell. */
    readonly slow: Effect.Effect<ReadonlyArray<Slow>>
  }
>()("retouch/page/Runner") {
  static readonly layer = (setup: Setup) =>
    Layer.effect(
      Runner,
      Effect.gen(function* () {
        const comfy = yield* ComfyClient.ComfyClient
        const studio = yield* Studio
        const { pretend, recipe, source } = setup
        const memory = makeMemory()
        const prompts = new Map<string, ComfySchema.PromptId>()
        // The tries that ComfyUI works on right now.
        const going = new Set<string>()
        // The ones that it is known to have finished, one way or the other.
        const ended = new Set<string>()

        // When only the connection was lost, as after a computer slept, ComfyUI still has the try. Asked for again, it
        // would stand in the queue twice.
        const takeOff = Effect.fnUntraced(function* (promptId: ComfySchema.PromptId) {
          yield* Effect.ignore(comfy("CancelQueued", { promptIds: [promptId] }))
          yield* Effect.ignore(comfy("Interrupt", { promptId }))
        })

        const start = Effect.fnUntraced(function* ({ id, seed, surface, words }: Ask) {
          const before = prompts.get(id)
          if (before !== undefined && !ended.has(before)) {
            yield* takeOff(before)
          }
          const inputs = yield* studio.ask("inputs", id, { transparent: recipe.mask === null })
          const asked = yield* Clock.currentTimeMillis
          let began = asked
          let drawn: { readonly at: number; readonly value: number } | undefined
          const events = comfy("RunTemplate", {
            source,
            previews: true,
            withWorkflow: true,
            params: {
              ...(recipe.words === null ? {} : { [recipe.words]: words }),
              ...(recipe.seed === null ? {} : { [recipe.seed]: seed }),
              ...(recipe.count === null ? {} : { [recipe.count]: 1 })
            },
            uploads: {
              [recipe.picture]: { filename: `retouch-photo-${inputs.name}.png`, bytes: inputs.picture },
              ...(recipe.mask === null
                ? {}
                : { [recipe.mask]: { filename: `retouch-part-${inputs.name}.png`, bytes: inputs.mask } })
            },
            randomizeSeeds: recipe.seed === null
          }).pipe(RunRecorder.record({ comfy }), Stream.provideService(RunRecords.RunRecords, memory.records))
          const nothing: ReadonlyArray<Progress> = []
          const queued = yield* Deferred.make<void>()
          // Whoever is in the queue this long while none of their own tries is drawn waits for somebody else.
          const forOthers = Stream.fromEffect(
            // The pretend ComfyUI paints before it says that it starts, which isn't waiting.
            pretend ? Effect.never : Deferred.await(queued)
          ).pipe(
            Stream.flatMap(() => Stream.fromSchedule(Schedule.spaced("4 seconds"))),
            Stream.map(() => (began === asked ? [Progress.Waiting({ others: going.size === 0 })] : nothing))
          )
          const told = Stream.mapEffect(events, (event) =>
            ComfySchema.RunEvent.match(event, {
              Queued: ({ promptId }) => {
                prompts.set(id, promptId)
                return Effect.as(Deferred.succeed(queued, undefined), [Progress.Waiting({ others: false })])
              },
              Started: () =>
                Effect.map(Clock.currentTimeMillis, (now) => {
                  began = now
                  going.add(id)
                  return [Progress.Loading()]
                }),
              Cached: () => Effect.succeed(nothing),
              Executing: () => Effect.succeed(nothing),
              Executed: () => Effect.succeed(nothing),
              ProgressState: () => Effect.succeed(nothing),
              Progress: ({ max, value }) =>
                Effect.map(Clock.currentTimeMillis, (now) => {
                  // A second sampler begins at 1 again.
                  drawn = drawn === undefined || value <= drawn.value ? { at: now, value } : drawn
                  const steps = value - drawn.value
                  const left = steps > 0 ? ((now - drawn.at) / steps) * (max - value) : null
                  return [Progress.Drawing({ share: value / Math.max(max, 1), left })]
                }),
              // A preview that can't be shown is no reason to lose the try.
              Preview: ({ format, image }) =>
                Effect.tryPromise({
                  try: () => createImageBitmap(new Blob([Uint8Array.from(image)], { type: `image/${format}` })),
                  catch: () => new NoPicture()
                }).pipe(
                  Effect.flatMap((sketch) => studio.hold(`sketch:${id}`, sketch)),
                  Effect.ignore,
                  Effect.as(nothing)
                ),
              Succeeded: Effect.fnUntraced(function* ({ outputs }) {
                // A workflow may show its mask on the way. What it saves is what it is for.
                const [image] = [...ComfySchema.imagesOf(outputs, { type: "output" }), ...ComfySchema.imagesOf(outputs)]
                if (image === undefined) {
                  return yield* new NoPicture()
                }
                const ms = (yield* Clock.currentTimeMillis) - began
                going.delete(id)
                const laid = yield* studio.ask("lay", id, yield* comfy("GetImage", image), surface)
                const facts = yield* holdLaid(studio, id, laid)
                yield* studio.drop(`sketch:${id}`)
                return [Progress.Ready({ facts, ms })]
              })
            })
          )
          return Stream.merge(told, forOthers, { haltStrategy: "left" }).pipe(
            // It ended by itself, so ComfyUI has it no more. After a lost connection nobody knows.
            Stream.onEnd(Effect.sync(() => void ended.add(prompts.get(id) ?? ""))),
            Stream.ensuring(Effect.sync(() => going.delete(id)))
          )
        })

        return Runner.of({
          run: (ask) =>
            Stream.unwrap(start(ask)).pipe(
              Stream.flattenIterable,
              Stream.catch((error) => Stream.succeed(Progress.Failed({ trouble: troubleOf(error) }))),
              // What nobody thought of ends this try, and not the page with everything on it.
              Stream.catchDefect((defect) =>
                Stream.as(
                  Stream.fromEffect(Effect.logError("A try broke", defect)),
                  Progress.Failed({ trouble: { what: "This try broke off", help: "Try it again." } })
                )
              )
            ),
          slow: Effect.sync(() =>
            Array.getSomes(
              Array.map(Array.fromIterable(prompts), ([id, promptId]) =>
                Option.map(memory.slowBecause(promptId), (says) => ({ id, says }))
              )
            )
          )
        })
      })
    )
}
