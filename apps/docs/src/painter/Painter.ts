/**
 * The image model of this site: it paints a landscape from a prompt, a seed
 * and a sampler's settings, on the visitor's own GPU, as a poster would show
 * it. It takes the settings as a diffusion model does. The seed composes the
 * picture, the steps bring it out of noise, and `cfg` says how hard it is
 * pushed toward the prompt.
 */
import { Context, Effect, Layer, RcRef, Schema, Semaphore } from "effect"
import { compose } from "./Composition.ts"
import { PainterUnavailable } from "./PainterUnavailable.ts"
import { faithAt, sampled } from "./Sampler.ts"
import { makeStudio, type Picture } from "./Studio.ts"
import { understand } from "./Words.ts"

export { PainterUnavailable } from "./PainterUnavailable.ts"

const AtLeastOne = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

export const Request = Schema.Struct({
  prompt: Schema.String,
  seed: Schema.Finite,
  width: AtLeastOne,
  height: AtLeastOne,
  steps: AtLeastOne,
  /** How far the picture has come: 0 is noise, `steps` the finished picture. */
  step: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** How closely the picture keeps to the prompt, normally from 1 to 20. About 7 is neutral. */
  cfg: Schema.Finite
})
export type Request = typeof Request.Type

export interface Options {
  readonly format: "png" | "jpeg"
  /** Makes the picture smaller, to this many pixels on its longer side. */
  readonly longest?: number
}

export class Painter extends Context.Service<
  Painter,
  {
    /**
     * Paints a picture. The same request gives the same picture on the same
     * machine. One larger than the browser can draw comes out smaller.
     */
    readonly paint: (request: Request, options: Options) => Effect.Effect<Uint8Array, PainterUnavailable>
  }
>()("docs/Painter") {}

const make = Effect.gen(function* () {
  const studios = yield* RcRef.make({
    acquire: Effect.gen(function* () {
      if (typeof OffscreenCanvas === "undefined") {
        return yield* new PainterUnavailable({ reason: "unsupported", detail: "this browser has no OffscreenCanvas." })
      }
      const canvas = new OffscreenCanvas(1, 1)
      return { canvas, studio: yield* makeStudio(canvas) }
    }),
    // The GPU's memory is not the painter's to keep.
    idleTimeToLive: "1 minute"
  })
  const turns = yield* Semaphore.make(1)

  const paintOnce = Effect.fnUntraced(function* (request: Request, { format, longest }: Options) {
    const { cfg, height, prompt, seed, width } = request
    const { canvas, studio } = yield* RcRef.get(studios)
    const share = Math.min(1, (longest ?? Infinity) / Math.max(width, height))
    const page = { width: Math.max(1, Math.round(width * share)), height: Math.max(1, Math.round(height * share)) }
    const faith = faithAt(cfg)
    const picture: Picture = {
      ...page,
      key: `${seed} ${faith} ${width}x${height} ${page.width}x${page.height} ${prompt}`,
      layout: (painted) => compose(understand(prompt), seed, painted, faith),
      sampled: sampled(request)
    }
    const scene = yield* studio.prepare(picture)
    const blob = yield* Effect.tryPromise({
      try: () => {
        // The canvas keeps what is on it only until this task ends.
        studio.develop(scene, picture)
        return canvas.convertToBlob({ type: `image/${format}`, quality: 0.92 })
      },
      catch: (cause) =>
        studio.isLost()
          ? new PainterUnavailable({ reason: "lost", detail: "the browser took the GPU away." })
          : new PainterUnavailable({ reason: "encode", detail: `the picture could not be encoded (${String(cause)}).` })
    })
    if (studio.isLost())
      return yield* new PainterUnavailable({ reason: "lost", detail: "the browser took the GPU away." })
    return new Uint8Array(yield* Effect.promise(() => blob.arrayBuffer()))
  })

  return Painter.of({
    paint: Effect.fn("Painter.paint")((request, options) =>
      Semaphore.withPermit(
        turns,
        Effect.scoped(paintOnce(request, options)).pipe(
          Effect.tapError(() => RcRef.invalidate(studios)),
          Effect.retry({ times: 1, while: (error) => error.reason === "lost" })
        )
      )
    )
  })
})

/** Paints with WebGL2 on an `OffscreenCanvas`, on the page or in a worker. It takes the GPU up with the first picture. */
export const layer: Layer.Layer<Painter> = Layer.effect(Painter, make)
