/** Lights up, once, the name that a link led to, to be found among the others around it. */
import { Effect, Stream } from "effect"
import { Subscription } from "effect/ui"
import { linkedParts } from "../app/linked.ts"

const lit = "color-mix(in srgb, currentColor 18%, transparent)"
const on = { background: lit, boxShadow: `0 0 0 0.3rem ${lit}` }
const off = { background: "transparent", boxShadow: "0 0 0 0.3rem transparent" }

const lightUp = (id: string) =>
  Effect.sync(() => {
    const part = document.getElementById(id)
    const name = part?.querySelector("h2, h3") ?? part
    name?.animate([on, { ...on, offset: 0.45 }, off], { duration: 1800, easing: "ease-out" })
  })

export const LightLinked = Subscription.make("LightLinked", Stream.drain(Stream.tap(linkedParts, (id) => lightUp(id))))
