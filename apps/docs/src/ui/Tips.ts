/**
 * The words for what has room for an icon only, beside it: of every element
 * with `data-tip`. The keyboard shows them at once, and a pointer when it
 * stays a moment. It is one part of the page, over everything else on it.
 */
import { type Duration, Effect, Option, Queue, Schema, Stream } from "effect"
import { Component, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

const Tip = Schema.Struct({
  text: Schema.String,
  /** The middle of what it is about, in the window. */
  middle: Schema.Finite,
  top: Schema.Finite,
  bottom: Schema.Finite,
  /** There is no room over it. */
  isUnder: Schema.Boolean
})
type Tip = typeof Tip.Type

const Message = UiSchema.TaggedEnum({ Pointed: { tip: Schema.NullOr(Tip) } })

const told = "[data-tip]"

const tipOf = (element: Element): Tip | null => {
  const text = element.getAttribute("data-tip")
  const { bottom, left, top, width } = element.getBoundingClientRect()
  const isInSight = bottom > 0 && top < window.innerHeight
  return text === null || text === "" || !isInSight
    ? null
    : { text, middle: left + width / 2, top, bottom, isUnder: top < 56 }
}

const toldAt = (target: EventTarget | null): Option.Option<Element> =>
  target instanceof Element ? Option.fromNullishOr(target.closest(told)) : Option.none()

/** Follows the pointer and the focus over the page. What it gives to say takes the place of what came before. */
const follow = (say: (tips: Stream.Stream<Tip | null>) => void): AbortController => {
  const controller = new AbortController()
  const { signal } = controller
  let shown = Option.none<Element>()
  let at = Option.none<Element>()
  let isByKeyboard = false
  let isByTouch = false
  // What an element says can change while it is said: `Copy the code` turns into `Copied`.
  // A finger can't ask for a name, so it gets only what its press led to.
  const changes = new MutationObserver(() =>
    Option.map(at, (element) => (isByTouch && Option.isSome(shown) ? hide() : tell(element)))
  )
  const watch = (next: Option.Option<Element>): void => {
    at = next
    changes.disconnect()
    Option.map(next, (element) => changes.observe(element, { attributeFilter: ["data-tip"] }))
  }

  const after = (wait: Duration.Input, element: Element) =>
    Stream.fromEffect(
      Effect.delay(
        Effect.sync(() => {
          shown = Option.some(element)
          return tipOf(element)
        }),
        wait
      )
    )
  const tell = (element: Element): void => {
    shown = Option.some(element)
    say(Stream.sync(() => tipOf(element)))
  }
  const reach = (next: Option.Option<Element>, isNow: boolean): void => {
    if (Option.getOrNull(next) === Option.getOrNull(at)) {
      return
    }
    watch(next)
    if (Option.isNone(next)) {
      return hide()
    }
    // From one button to the next there is nothing to wait for.
    if (isNow || Option.isSome(shown)) {
      tell(next.value)
    } else {
      say(after("450 millis", next.value))
    }
  }
  const hide = (): void => {
    shown = Option.none()
    say(Stream.succeed(null))
  }
  // The focus goes to a button out of sight by a scroll, so its tip comes back when the page stands still.
  const scrolled = (): void => {
    if (isByKeyboard && Option.isSome(shown)) {
      say(Stream.concat(Stream.succeed(null), after("120 millis", shown.value)))
    } else if (Option.isSome(shown)) {
      hide()
    }
  }

  document.addEventListener(
    "pointerover",
    ({ pointerType, target }) => {
      if (pointerType !== "touch") {
        isByKeyboard = false
        isByTouch = false
        reach(toldAt(target), false)
      }
    },
    { signal, passive: true }
  )
  document.documentElement.addEventListener("pointerleave", () => reach(Option.none(), true), { signal })
  document.addEventListener(
    "pointerdown",
    ({ pointerType }) => {
      isByTouch = pointerType === "touch"
      hide()
    },
    { signal, passive: true, capture: true }
  )
  document.addEventListener("click", ({ target }) => isByTouch && watch(toldAt(target)), { signal, capture: true })
  document.addEventListener(
    "focusin",
    ({ target }) => {
      if (target instanceof Element && target.matches(":focus-visible")) {
        isByKeyboard = true
        isByTouch = false
        reach(toldAt(target), true)
      }
    },
    { signal }
  )
  document.addEventListener("focusout", () => reach(Option.none(), true), { signal })
  document.addEventListener("scroll", () => scrolled(), { signal, passive: true, capture: true })
  document.addEventListener("keydown", ({ key }) => key === "Escape" && Option.isSome(shown) && hide(), {
    signal,
    capture: true
  })
  signal.addEventListener("abort", () => changes.disconnect())
  return controller
}

const FollowTips = Mount.makeStream("FollowTips", {}, (_: HTMLElement) =>
  Stream.callback<Stream.Stream<Tip | null>>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => follow((tips) => void Queue.offerUnsafe(queue, tips))),
      (controller) => Effect.sync(() => controller.abort())
    )
  ).pipe(
    Stream.switchMap((tips) => tips),
    Stream.changes
  )
)

/** A dialog lies over the whole page, and what is shown last lies over the dialog. */
const ShowOnTop = Mount.make("ShowOnTop", {}, (element: HTMLElement) =>
  Effect.sync(() => {
    element.showPopover()
    return Component.noop
  })
)

export const Tips = Html.component({
  name: "Tips",
  model: Schema.Struct({ tip: Schema.NullOr(Tip) }),
  message: Message
}).make({
  init: () => ({ tip: null }),
  update: { Pointed: ($, { tip }) => $.set({ tip }) },
  view: (h, { tip }) =>
    // What it says is the name of what it is about, which is read aloud there.
    h.div
      .class("tips")
      .attr("aria-hidden", "true")
      .onMount(FollowTips().pipe(Mount.map((next) => Message.Pointed({ tip: next }))))
      .children(
        tip !== null &&
          h.div
            .key(`${tip.middle} ${tip.top}`)
            .class("tip", tip.isUnder && "is-under")
            .attr("popover", "manual")
            .style({ "--middle": `${tip.middle}px`, "--over": `${tip.top}px`, "--under": `${tip.bottom}px` })
            .onMount(ShowOnTop())
            .children(tip.text)
      )
})
