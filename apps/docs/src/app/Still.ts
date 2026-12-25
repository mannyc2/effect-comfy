/**
 * Waits while one page turns into another. The browser gives up on that as
 * soon as something that takes part in it goes away, so what would replace a
 * part of the page is to come after it.
 */
import { Effect } from "effect"
import { Command } from "effect/ui"

const turning = ":active-view-transition"

const isTurning = (): boolean => CSS.supports(`selector(${turning})`) && document.documentElement.matches(turning)

const nextFrame = Effect.callback<void>((resume) => {
  const frame = requestAnimationFrame(() => resume(Effect.void))
  return Effect.sync(() => cancelAnimationFrame(frame))
})

/** Done at once, unless a page is on its way in. */
export const WaitForPage = Command.make("docs/WaitForPage", {}, () =>
  Effect.suspend(() => (isTurning() ? Effect.repeat(nextFrame, { while: () => isTurning() }) : Effect.void))
)
