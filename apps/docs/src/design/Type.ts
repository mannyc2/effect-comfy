/** One typeface with two axes, and what of the site is set at each of its corners. */
import { Array, Effect, Option, Queue, Schema, Stream } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { declaredFor, textOf } from "./stylesheet.ts"

const scale = [
  { name: "h1", sample: "Galaxy in a bottle", use: "The title of a page" },
  { name: "h2", sample: "Close to it", use: "A part of a page" },
  { name: "h3", sample: "When a run fails", use: "A part of a part" },
  { name: "--lead", sample: "An image from words, in twelve seconds.", use: "Under a title" },
  {
    name: "--body",
    sample: "A program says which services it needs, and a layer gives them.",
    use: "Everything that is read"
  },
  { name: "--note", sample: "Times, memory and votes are made up.", use: "What goes beside it" },
  { name: "--small", sample: "832 by 1216", use: "In a bar, and in a table" }
] as const

const headings = ["h1", "h2", "h3"] as const

/** The sizes as the stylesheet has them. */
export const Scale = <M>(h: Html.H<M>) =>
  h.dl.class("type-scale").children(
    Array.map(scale, ({ name, sample, use }) => {
      const size = textOf(declaredFor(name), "font-size") || textOf(declaredFor(":root"), name)
      return h.div.key(name).children(
        h.dt.children(use, h.code.children(size)),
        h.dd.children(
          Option.match(
            Array.findFirst(headings, (each) => each === name),
            {
              onNone: () => h.p.style({ fontSize: `var(${name})` }).children(sample),
              // It looks like one, and isn't a heading of this page.
              onSome: (heading) => h.el(heading).attr("role", "presentation").children(sample)
            }
          )
        )
      )
    })
  )

const Place = Schema.Struct({ mono: Schema.Finite, casual: Schema.Finite })
type Place = typeof Place.Type

const corners: ReadonlyArray<Place & { readonly name: string }> = [
  { name: "Headings", mono: 0, casual: 1 },
  { name: "Comments", mono: 1, casual: 1 },
  { name: "Reading", mono: 0, casual: 0 },
  { name: "Code", mono: 1, casual: 0 }
]

const Message = UiSchema.TaggedEnum({
  Went: { place: Place },
  Dragged: { place: Place }
})

const shareOf = (at: number, from: number, size: number): number => Math.min(1, Math.max(0, (at - from) / size))

/** Where the pointer is in a square while it is pressed there. */
const FollowPad = Mount.makeStream("FollowPad", {}, (pad: HTMLElement) =>
  Stream.callback<Place>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const quiet = new AbortController()
        const tell = ({ clientX, clientY }: PointerEvent): void => {
          const { height, left, top, width } = pad.getBoundingClientRect()
          void Queue.offerUnsafe(queue, {
            mono: shareOf(clientX, left, width),
            casual: 1 - shareOf(clientY, top, height)
          })
        }
        pad.addEventListener(
          "pointerdown",
          (event) => {
            pad.setPointerCapture(event.pointerId)
            tell(event)
          },
          { signal: quiet.signal }
        )
        pad.addEventListener("pointermove", (event) => pad.hasPointerCapture(event.pointerId) && tell(event), {
          signal: quiet.signal
        })
        return quiet
      }),
      (quiet) => Effect.sync(() => quiet.abort())
    )
  )
)

/** The square of the two axes. Each corner is a voice of the site, and a point between them is none. */
export const Voices = Html.component({
  name: "Voices",
  model: Schema.Struct({ place: Place, isDragged: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ place: { mono: 0, casual: 1 }, isDragged: false }),
  update: {
    Went: ($, { place }) => $.set({ place, isDragged: false }),
    Dragged: ($, { place }) => $.set({ place, isDragged: true })
  },
  view: (h, { isDragged, place }) =>
    h.div
      .class("voices", isDragged && "is-dragged")
      .style({ "--mono": `${place.mono}`, "--casual": `${place.casual}` })
      .children(
        h.div
          .class("voices-pad")
          .onMount(FollowPad().pipe(Mount.map((next) => Message.Dragged({ place: next }))))
          .children(h.p.class("voices-word").children("Galaxy"), h.span.class("voices-point")),
        Array.map(corners, ({ casual, mono, name }) =>
          h.button
            .key(name)
            .class("voice", mono === 1 && "is-right", casual === 0 && "is-under")
            .attrs({ type: "button", "aria-pressed": `${place.mono === mono && place.casual === casual}` })
            .style({ fontVariationSettings: `"MONO" ${mono}, "CASL" ${casual}` })
            .on("click", Message.Went({ place: { mono, casual } }))
            .children(name)
        )
      )
})
