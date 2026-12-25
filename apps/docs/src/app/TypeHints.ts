/**
 * What the compiler says of a name, beside the name, for all code of the site.
 * A pointer over a name shows it, and so do the arrow keys in code that has
 * the focus. It is one part of the page: the code itself only carries the text.
 */
import { Array, Effect, Option, Queue, Schema, Stream } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

const Hint = Schema.Struct({
  text: Schema.String,
  /** Where the name is in the window. */
  left: Schema.Finite,
  top: Schema.Finite,
  bottom: Schema.Finite,
  /** Whether there is more room over the name than under it. */
  isAbove: Schema.Boolean
})
type Hint = typeof Hint.Type

const Message = UiSchema.TaggedEnum({ Pointed: { hint: Schema.NullOr(Hint) } })

const typed = "[data-type]"

/** What the page says of a name, and where the name was then. */
interface Told {
  readonly name: Element
  readonly hint: Hint
}

const toldOf = (name: Element): Option.Option<Told> =>
  Option.map(Option.fromNullishOr(name.getAttribute("data-type")), (text) => {
    // A name that wraps is in two places. The words go to the first.
    const box = name.getClientRects()[0] ?? name.getBoundingClientRect()
    return {
      name,
      hint: { text, left: box.left, top: box.top, bottom: box.bottom, isAbove: box.top > innerHeight * 0.6 }
    }
  })

const hasMoved = ({ hint, name }: Told): boolean =>
  !Option.exists(toldOf(name), (now) => now.hint.left === hint.left && now.hint.top === hint.top)

const nameAt = (target: EventTarget | null): Option.Option<Element> =>
  target instanceof Element ? Option.fromNullishOr(target.closest(typed)) : Option.none()

/** Which way a key goes from name to name. */
const wayOf = ({ altKey, ctrlKey, key, metaKey }: KeyboardEvent): number =>
  altKey || ctrlKey || metaKey ? 0 : key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0

/** Follows the pointer and the keys over all code. What it gives to say takes the place of what came before. */
const follow = (say: (hint: Effect.Effect<Hint | null>) => void): AbortController => {
  const controller = new AbortController()
  const { signal } = controller
  let told = Option.none<Told>()
  const tell = (name: Option.Option<Element>): Hint | null => {
    Option.map(told, (before) => before.name.classList.remove("is-told"))
    told = Option.flatMap(name, (each) => toldOf(each))
    Option.map(told, (now) => now.name.classList.add("is-told"))
    return Option.getOrNull(Option.map(told, ({ hint }) => hint))
  }
  const now = (name: Option.Option<Element>) => say(Effect.succeed(tell(name)))
  const hide = () => now(Option.none())

  document.addEventListener(
    "pointerover",
    ({ target }) => {
      const name = nameAt(target)
      // From one name to the next there is nothing to wait for.
      if (Option.isNone(name) || Option.isSome(told)) {
        now(name)
      } else {
        say(
          Effect.delay(
            Effect.sync(() => tell(name)),
            "280 millis"
          )
        )
      }
    },
    { signal, passive: true }
  )
  document.addEventListener("pointerdown", ({ target }) => Option.isNone(nameAt(target)) && hide(), {
    signal,
    passive: true
  })
  document.addEventListener("focusout", () => hide(), { signal, passive: true })
  // The keys scroll to a name before the page says something of it, so that it stays.
  document.addEventListener("scroll", () => Option.exists(told, (each) => hasMoved(each)) && hide(), {
    signal,
    passive: true,
    capture: true
  })
  document.addEventListener(
    "keydown",
    (event) => {
      const block = event.target
      if (!(block instanceof HTMLElement) || !block.matches("pre.code")) {
        return
      }
      if (event.key === "Escape") {
        return hide()
      }
      const way = wayOf(event)
      const names = Array.fromIterable(block.querySelectorAll(typed))
      const next = Option.match(
        Option.flatMap(told, ({ name }) => Array.findFirstIndex(names, (each) => each === name)),
        {
          onNone: () => (way > 0 ? Array.head(names) : Array.last(names)),
          onSome: (at) => Array.get(names, at + way)
        }
      )
      if (way !== 0 && Option.isSome(next)) {
        event.preventDefault()
        next.value.scrollIntoView({ block: "nearest" })
        now(next)
      }
    },
    { signal }
  )
  return controller
}

const FollowNames = Mount.makeStream("FollowNames", {}, (_: HTMLElement) =>
  Stream.callback<Effect.Effect<Hint | null>>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => follow((hint) => void Queue.offerUnsafe(queue, hint))),
      (controller) => Effect.sync(() => controller.abort())
    )
  ).pipe(
    Stream.switchMap((hint) => Stream.fromEffect(hint)),
    Stream.changes
  )
)

export const TypeHints = Html.component({
  name: "TypeHints",
  model: Schema.Struct({ hint: Schema.NullOr(Hint) }),
  message: Message
}).make({
  init: () => ({ hint: null }),
  update: { Pointed: ($, { hint }) => $.set({ hint }) },
  view: (h, { hint }) =>
    h.div
      .class("hints")
      .attr("aria-live", "polite")
      .onMount(FollowNames().pipe(Mount.map((next) => Message.Pointed({ hint: next }))))
      .children(
        hint !== null &&
          h.pre
            .class("hint", hint.isAbove && "is-above")
            .style({
              "--left": `${hint.left}px`,
              "--top": `${hint.top}px`,
              "--bottom": `${hint.bottom}px`
            })
            .children(hint.text)
      )
})
