/**
 * A picture as a sampler makes it. For a run that is over, it is worked out
 * from the finished picture. While one runs, it is the previews that come.
 */
import { Effect, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { fillWithNoise, paintOnItsWay } from "../run/noise.ts"

// About as fine as what a model works on.
const longest = 176
const settles = 200

const start = (canvas: HTMLCanvasElement, href: string) => {
  const context = canvas.getContext("2d")
  const picture = new Image()
  const [rough, noise] = [document.createElement("canvas"), document.createElement("canvas")]
  const still = matchMedia("(prefers-reduced-motion: reduce)")
  let isLoaded = false
  let from = 0
  let share = 0
  let since = 0
  let frame = 0

  const paint = (at: number): void => {
    if (context !== null && isLoaded) {
      paintOnItsWay(context, { picture, noise, rough, width: canvas.width, height: canvas.height }, at)
    }
  }
  // A frame's time can be a little before the one it was asked for at.
  const now = (time: number): number => from + (share - from) * Math.min(1, Math.max(0, (time - since) / settles))
  const step = (time: number): void => {
    paint(still.matches ? share : now(time))
    frame = time - since < settles && !still.matches ? requestAnimationFrame((next) => step(next)) : 0
  }
  picture.addEventListener("load", () => {
    const scale = longest / Math.max(picture.naturalWidth, picture.naturalHeight)
    for (const sheet of [canvas, noise]) {
      sheet.width = Math.round(picture.naturalWidth * scale)
      sheet.height = Math.round(picture.naturalHeight * scale)
    }
    const grain = noise.getContext("2d")
    if (grain !== null) {
      fillWithNoise(grain, noise.width, noise.height)
    }
    isLoaded = true
    paint(share)
  })
  picture.src = href
  return {
    show: (next: number): void => {
      const time = performance.now()
      from = now(time)
      share = next
      since = time
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame((each) => step(each))
    },
    close: (): void => cancelAnimationFrame(frame)
  }
}

const ShowPicture = Mount.make(
  "ShowPicture",
  { args: { href: Schema.String, share: Schema.Finite } },
  (canvas: HTMLCanvasElement, { href }, changes) =>
    Effect.gen(function* () {
      const picture = yield* Effect.acquireRelease(
        Effect.sync(() => start(canvas, href)),
        (each) => Effect.sync(() => each.close())
      )
      yield* Stream.runForEach(changes, ({ share }) => Effect.sync(() => picture.show(share)))
      return Component.noop
    })
)

/** The picture at `share` of its way out of the noise, from 0 to 1. */
export const Develop = <M>(h: Html.H<M>, options: { readonly href: string; readonly share: number }) =>
  h.canvas.class("develop").attr("aria-hidden", "true").onMount(ShowPicture(options))

const fades = 140

/** Shows one picture after the other. The last one stays until the next is there. */
const ShowPreviews = Mount.make(
  "ShowPreviews",
  { args: { href: Schema.String } },
  (canvas: HTMLCanvasElement, _args, changes) =>
    Effect.gen(function* () {
      const context = canvas.getContext("2d")
      yield* Stream.runForEach(changes, ({ href }) =>
        Effect.gen(function* () {
          const picture = new Image()
          picture.src = href
          yield* Effect.promise(() => picture.decode())
          if (context === null) {
            return
          }
          if (canvas.width !== picture.naturalWidth || canvas.height !== picture.naturalHeight) {
            canvas.width = picture.naturalWidth
            canvas.height = picture.naturalHeight
            context.drawImage(picture, 0, 0)
            return
          }
          const since = performance.now()
          const fade = (resume: () => void): number =>
            requestAnimationFrame((time) => {
              context.globalAlpha = Math.min(1, Math.max(0.12, (time - since) / fades))
              context.drawImage(picture, 0, 0)
              if (context.globalAlpha < 1) {
                fade(resume)
              } else {
                resume()
              }
            })
          yield* Effect.callback<void>((resume) => void fade(() => resume(Effect.void)))
        }).pipe(Effect.ignoreCause)
      )
      return Component.noop
    })
)

/** The previews of a run, as they come. */
export const Previews = <M>(h: Html.H<M>, options: { readonly href: string }) =>
  h.canvas.class("develop").attr("aria-hidden", "true").onMount(ShowPreviews(options))
