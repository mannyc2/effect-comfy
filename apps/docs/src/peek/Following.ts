/** Follows the pointer and the focus over the links of the page that lead to something there is a card of. */
import { Array, Effect, Option, Queue, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import { areaOf, namesOf } from "./leads.ts"

/** A link that is pointed at. */
export const Pointed = Schema.Struct({
  to: Schema.String,
  /** It shows a picture itself. */
  isPictured: Schema.Boolean,
  /** Where it is in the window. */
  at: Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite })
})
export type Pointed = typeof Pointed.Type

/** The card, over which the pointer may go without closing it. */
export const card = "link-card"

/** On what says as much of its links as a card would. */
export const saysAll = { "data-says-all": "" }

/** How long, in milliseconds, the pointer rests on a link before the card opens, and when it is open for another. */
const rest = { first: 320, next: 140 }
const leave = 220

const isOver = (box: DOMRect, { clientX: x, clientY: y }: { readonly clientX: number; readonly clientY: number }) =>
  x >= box.left && x <= box.right && y >= box.top && y <= box.bottom

const hasCard = (link: HTMLAnchorElement, to: string): boolean =>
  Option.isSome(namesOf(to)) ||
  (Option.isSome(areaOf(to)) &&
    // Not for another place on the same page, nor for a button, which says what it does.
    link.pathname !== location.pathname &&
    link.closest("[data-says-all], .button, dialog") === null)

const pointedAt = (link: HTMLAnchorElement, event?: PointerEvent): Option.Option<Pointed> => {
  const to = link.getAttribute("href") ?? ""
  if (!hasCard(link, to)) {
    return Option.none()
  }
  // One that wraps is in two places.
  const boxes = Array.fromIterable(link.getClientRects())
  const over = event === undefined ? Option.none() : Array.findFirst(boxes, (box) => isOver(box, event))
  return Option.map(
    Option.orElse(over, () => Array.head(boxes)),
    ({ height, width, x, y }) => ({
      to,
      isPictured: link.querySelector("img, canvas") !== null,
      at: { x, y, width, height }
    })
  )
}

/** What the pointer or the focus asks for. It happens when nothing else is asked for in that many milliseconds. */
interface Wish {
  readonly after: number
  /** The link whose card is to open, or none to close the one that is open. */
  readonly link: HTMLAnchorElement | null
  readonly event?: PointerEvent
}

/** Tells what is asked for. `undefined` keeps things as they are. */
const listen = (isOpen: () => Element | null, tell: (wish: Wish | undefined) => void): AbortController => {
  const controller = new AbortController()
  const options = { signal: controller.signal, passive: true }

  // Not `pointerover`, which also comes when another page or a scroll puts a link below a pointer that rests.
  let under: Element | null = null
  document.addEventListener(
    "pointermove",
    (event) => {
      const { pointerType, target } = event
      if (pointerType === "touch" || !(target instanceof Element)) {
        return
      }
      const open = target.closest(`.${card}`)
      const over = open ?? target.closest<HTMLAnchorElement>("a[href]")
      if (over === under) {
        return
      }
      under = over
      if (over !== null && (over === open || over === isOpen())) {
        return tell(undefined)
      }
      if (over instanceof HTMLAnchorElement && Option.isSome(pointedAt(over))) {
        return tell({ after: isOpen() === null ? rest.first : rest.next, link: over, event })
      }
      tell({ after: leave, link: null })
    },
    options
  )
  document.addEventListener(
    "pointerdown",
    ({ target }) => {
      if (!(target instanceof Element && target.closest(`.${card}`) !== null)) {
        tell({ after: 0, link: null })
      }
    },
    options
  )
  document.addEventListener("scroll", () => tell({ after: 0, link: null }), { ...options, capture: true })
  document.addEventListener(
    "focusin",
    ({ target }) => {
      if (
        target instanceof HTMLAnchorElement &&
        target.matches(":focus-visible") &&
        target.closest(`.${card}`) === null
      ) {
        tell({ after: rest.first, link: target })
      }
    },
    options
  )
  document.addEventListener("focusout", () => tell({ after: leave, link: null }), options)
  document.addEventListener("keydown", ({ key }) => key === "Escape" && tell({ after: 0, link: null }), options)
  return controller
}

export const FollowLinks = Mount.makeStream("FollowLinks", {}, (_: HTMLElement) =>
  Stream.suspend(() => {
    let open: Element | null = null
    return Stream.callback<Wish | undefined>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          listen(
            () => open,
            (wish) => void Queue.offerUnsafe(queue, wish)
          )
        ),
        (controller) => Effect.sync(() => controller.abort())
      )
    ).pipe(
      Stream.switchMap((wish) =>
        wish === undefined ? Stream.empty : Stream.fromEffect(Effect.delay(Effect.succeed(wish), wish.after))
      ),
      Stream.map(({ event, link }) => {
        const pointed = link === null ? Option.none() : pointedAt(link, event)
        open = Option.isSome(pointed) ? link : null
        return Option.getOrNull(pointed)
      }),
      Stream.changes
    )
  })
)
