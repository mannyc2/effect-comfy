/** Lights up, once, the name that a link led to, to be found among the others around it. */
import { Effect, Option, Stream, String } from "effect"
import { Router, Subscription } from "effect/ui"

const lit = "color-mix(in srgb, currentColor 18%, transparent)"
const on = { background: lit, boxShadow: `0 0 0 0.3rem ${lit}` }
const off = { background: "transparent", boxShadow: "0 0 0 0.3rem transparent" }

const lightUp = (id: string) =>
  Effect.sync(() => {
    const part = document.getElementById(id)
    const name = part?.querySelector("h2, h3") ?? part
    name?.animate([on, { ...on, offset: 0.45 }, off], { duration: 1800, easing: "ease-out" })
  })

const idOf = (hash: string): Option.Option<string> =>
  hash.length > 1 ? Option.liftThrowable(() => decodeURIComponent(String.slice(hash, 1)))() : Option.none()

/** Going back leads to where the reader was, not to a part. */
export const LightLinked = Subscription.make(
  "LightLinked",
  Stream.unwrap(
    Effect.map(Router.Router, ({ changes }) =>
      changes.pipe(
        Stream.tap(({ action, hash }) =>
          Option.match(action === "pop" ? Option.none() : idOf(hash), {
            onNone: () => Effect.void,
            onSome: (id) => lightUp(id)
          })
        ),
        Stream.drain
      )
    )
  )
)
