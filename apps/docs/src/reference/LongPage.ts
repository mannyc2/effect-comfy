/** A page with many parts, and beside it what they are. It marks the part that is read as the page scrolls. */
import { Array, Option, Schema } from "effect"
import { Command, Mount, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { Sheet } from "../ui/Sheet.ts"
import { Contents, Group } from "./Contents.ts"
import { FocusPart } from "./FocusPart.ts"
import { FollowParts } from "./Following.ts"
import { LightLinked } from "./Lighting.ts"

const Message = UiSchema.TaggedEnum({
  Reached: { part: Schema.String },
  Filtered: { text: Schema.String },
  OpenedList: {},
  ClosedList: {},
  WentTo: { part: Schema.String },
  Arrived: { part: Schema.String }
})

const nameOf = (groups: ReadonlyArray<Group>, id: string | null) =>
  Option.map(
    Array.findFirst(
      Array.flatMap(groups, ({ parts }) => parts),
      (part) => part.id === id
    ),
    ({ name }) => name
  )

export const LongPage = Html.component({
  name: "LongPage",
  props: Schema.Struct({ groups: Schema.Array(Group) }),
  model: Schema.Struct({
    /** The part that is read. */
    at: Schema.NullOr(Schema.String),
    filter: Schema.String,
    /** The list is open over the page, in a window without room beside it. */
    isListed: Schema.Boolean
  }),
  message: Message,
  /** `beside` is over the list, `lead` begins the page, and the parts are in `body`, each with `data-part`. */
  slots: ["beside", "lead", "body"]
}).make({
  init: () => ({ at: null, filter: "", isListed: false }),
  update: {
    Reached: ($, { part }) => $.evolve({ at: part }),
    Filtered: ($, { text }) => $.evolve({ filter: text }),
    OpenedList: ($) => $.evolve({ isListed: true, filter: "" }),
    ClosedList: ($) => $.evolve({ isListed: false, filter: "" }),
    // The router scrolls to the part. The list gives the focus back to its button as it closes, so this comes after.
    WentTo: ($, { part }) =>
      ($.model.isListed ? $.evolve({ isListed: false, filter: "" }) : $.evolve({})).run(
        HtmlCommand.waitForPaint(() => Message.Arrived({ part }))
      ),
    Arrived: ($, { part }) => $.run(FocusPart.make({ part }).pipe(Command.asNoop))
  },
  subscriptions: () => [LightLinked],
  view: (h, { at, filter, isListed }) => {
    const { groups } = h.props
    const contents = {
      groups,
      at,
      filter,
      onFilter: (text: string) => Message.Filtered({ text }),
      onGo: (part: string) => Message.WentTo({ part })
    }
    return h.div
      .class("manual")
      .onMount(FollowParts().pipe(Mount.map((part) => Message.Reached({ part }))))
      .children(
        h.nav.class("contents").attr("aria-label", "On this page").children(h.slots.beside, Contents(h, contents)),
        h.article.class("manual-page").children(h.slots.lead, h.slots.body),
        h.div.class("contents-open").children(
          Sheet(h, {
            key: "contents",
            open: isListed,
            title: "On this page",
            button: { words: Option.getOrElse(nameOf(groups, at), () => "On this page"), icon: "list" },
            onOpen: Message.OpenedList(),
            onClose: Message.ClosedList(),
            body: () => h.div.class("contents-sheet").children(Contents(h, contents))
          })
        )
      )
  }
})
