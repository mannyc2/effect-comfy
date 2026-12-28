/**
 * Opens a workflow from anywhere on the site. A file over a page turns the
 * window into the canvas, where a node waits for it. What is dropped there, or
 * comes by way of the `Inbox`, is read, and a page shows it: its own, or the
 * tool that someone is at.
 */
import { Array, Effect, Option, Schema, Stream, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Mount, Router, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlFiles, HtmlSubscription } from "effect/ui/html"
import { Dialog } from "effect/ui/kit"
import { Card } from "../data/Opened.ts"
import { DocsRoute } from "../routes.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { Cable } from "../ui/Cable.ts"
import { GetOpened, Glimpse, TakeFile } from "./commands.ts"
import { accepted, Handed } from "./files.ts"
import { Inbox } from "./Inbox.ts"
import { leadsTo, shownOn } from "./leadsTo.ts"
import { WatchHands } from "./watch.ts"

const TheFile = Schema.instanceOf(File)

const State = UiSchema.TaggedEnum({
  Idle: {},
  Held: { isPicture: Schema.Boolean },
  Reading: {
    name: Schema.String,
    /** The file itself, when it is a picture. */
    picture: Schema.NullOr(Schema.String),
    /** What it is called on the shelf, once it is there. */
    id: Schema.NullOr(Schema.String)
  },
  Refused: { name: Schema.String, reason: Schema.String }
})
type State = typeof State.Type

const Message = UiSchema.TaggedEnum({
  Held: { isPicture: Schema.Boolean },
  TakenAway: {},
  Given: Handed.fields,
  GivenSeveral: { count: Schema.Int },
  Glimpsed: { href: Schema.String },
  Took: { card: Card },
  /** Its page has all that it shows. */
  Ready: {},
  /** The page that shows is another one. */
  Moved: {},
  Refused: { reason: Schema.String },
  ClickedAnother: {},
  Picked: { files: Schema.Array(TheFile) },
  Closed: {}
})

const isReading = State.guards.Reading

/** The node that takes the file, or that failed to. */
const refused = <M>(
  h: Html.H<M>,
  state: State,
  { onAnother, onClose }: { readonly onAnother: M; readonly onClose: M }
) => {
  const { name, reason } = State.guards.Refused(state) ? state : { name: "", reason: "" }
  return Dialog(h, {
    key: "refused",
    props: { open: State.guards.Refused(state) },
    onEmit: { RequestedOpen: () => undefined, RequestedClose: () => onClose, Settled: () => undefined },
    view: (dialog) =>
      h.div.children(
        dialog
          .portal(h.div)
          ?.children(
            dialog.backdrop(h.div.class("drops-canvas")),
            dialog
              .viewport(h.div.class("drops-window canvas-scope"))
              .children(
                dialog
                  .popup(h.div.class("drop-node is-refused"))
                  .children(
                    dialog.title(h.h2.class("drop-title")).children(name),
                    h.div
                      .class("drop-body")
                      .children(
                        dialog.description(h.p).children(reason),
                        h.div
                          .class("drop-buttons")
                          .children(
                            Button(h, { onPress: onAnother }).children("Choose another file"),
                            dialog.close(h.button.class(buttonClass({ look: "quiet" }))).children("Close")
                          )
                      )
                  )
              )
          )
      )
  })
}

export const DropsNoDeps = Html.component({
  name: "Drops",
  props: Schema.Struct({
    /** The page that shows. */
    route: DocsRoute
  }),
  model: Schema.Struct({ state: State }),
  message: Message,
  queries: {
    page: {
      query: GetOpened,
      args: ({ model: { state } }) => (isReading(state) && state.id !== null ? { id: state.id } : undefined),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? Message.Ready()
          : Option.match(AsyncResult.error(result), {
              onNone: () => undefined,
              onSome: (error) =>
                Message.Refused({
                  reason: Predicate.isTagged(error, "CannotRead") ? error.reason : "Your browser didn’t keep this file."
                })
            })
    }
  },
  // Nobody reads the file any more once the page has been loaded again.
  restore: false
}).make({
  init: () => ({ state: State.Idle() }),
  update: ($, message) => {
    const { state } = $.model
    const { route } = $.props
    const stop = (next: State) =>
      $.evolve({ state: next }).run(Command.interrupt(TakeFile)).run(Command.interrupt(Glimpse))
    const take = ({ file, isOnDisk }: Handed) =>
      $.evolve({ state: State.Reading({ name: file.name, picture: null, id: null }) })
        .run(Glimpse.make({ file }).pipe(Command.map((href) => Message.Glimpsed({ href }))))
        .run(
          TakeFile.make({ file, isOnDisk }).pipe(
            Command.match({
              onSuccess: (card) => Message.Took({ card }),
              onFailure: ({ reason }) => Message.Refused({ reason })
            })
          )
        )
    return Message.match(message, {
      Held: ({ isPicture }) => (isReading(state) ? $.model : $.evolve({ state: State.Held({ isPicture }) })),
      TakenAway: () => (State.guards.Held(state) ? $.evolve({ state: State.Idle() }) : $.model),
      Given: (handed) => take(handed),
      GivenSeveral: ({ count }) =>
        stop(State.Refused({ name: `${count} files`, reason: "This site opens one file at a time." })),
      Glimpsed: ({ href }) => (isReading(state) ? $.evolve({ state: { ...state, picture: href } }) : $.model),
      Took: ({ card: { id } }) =>
        !isReading(state)
          ? $.model
          : shownOn(route) === id
            ? stop(State.Idle())
            : $.evolve({ state: { ...state, id } }),
      // The canvas stays until the page is there, and goes with the page that was.
      Ready: () =>
        isReading(state) && state.id !== null
          ? $.run(Router.push(DocsRoute, leadsTo(route, state.id)).pipe(Command.asNoop))
          : $.model,
      Moved: () => (isReading(state) && state.id === shownOn(route) ? stop(State.Idle()) : $.model),
      Refused: ({ reason }) => (isReading(state) ? stop(State.Refused({ name: state.name, reason })) : $.model),
      ClickedAnother: () => $.run(HtmlFiles.pick(({ files }) => Message.Picked({ files }), { accept: accepted })),
      Picked: ({ files }) =>
        Option.match(Array.head(files), { onNone: () => $.model, onSome: (file) => take({ file, isOnDisk: true }) }),
      Closed: () => stop(State.Idle())
    })
  },
  subscriptions: ({ model: { state }, props }) => [
    Subscription.make("inbox", "all", () =>
      Stream.unwrap(Effect.map(Inbox, ({ files }) => Stream.map(files, (handed) => Message.Given(handed))))
    ),
    Subscription.make("page", shownOn(props.route) ?? "", () => Stream.succeed(Message.Moved())),
    isReading(state) && HtmlSubscription.shortcuts([{ key: "Escape", message: Message.Closed() }])
  ],
  view: (h, { state }) => {
    const isShown = State.guards.Held(state) || (isReading(state) && state.id !== shownOn(h.props.route))
    return h.div
      .class("drops")
      .onMount(
        WatchHands().pipe(
          Mount.map((brought) =>
            Predicate.isTagged(brought, "Held")
              ? Message.Held({ isPicture: brought.isPicture })
              : Predicate.isTagged(brought, "Given")
                ? Message.Given({ file: brought.file, isOnDisk: brought.isOnDisk })
                : Predicate.isTagged(brought, "Several")
                  ? Message.GivenSeveral({ count: brought.count })
                  : Message.TakenAway()
          )
        )
      )
      .children(
        isShown &&
          h.div
            .key("canvas")
            .class("drops-canvas drops-window canvas-scope", State.guards.Held(state) && "is-held")
            .children(
              isReading(state)
                ? h.div
                    .key("node")
                    .class("drop-node")
                    .children(
                      h.p.class("drop-title").attr("role", "status").children(`Reading ${state.name}`),
                      h.div
                        .class("drop-body")
                        .children(
                          state.picture === null
                            ? h.span.class("drop-room")
                            : h.img.class("drop-picture").attrs({ src: state.picture, alt: "" })
                        )
                    )
                : h.div
                    .key("node")
                    .class("drop-node is-waiting")
                    .children(
                      h.p.class("drop-title").children("Open a workflow"),
                      h.div.class("drop-body").children(h.span.class("drop-room").children("Drop it anywhere")),
                      h.span.class("drop-socket").attr("data-socket", "")
                    ),
              State.guards.Held(state) && h.span.key("hand").class("drop-hand"),
              Cable(h, {
                from: ".drop-hand",
                to: State.guards.Held(state) ? Option.some(".drop-socket") : Option.none(),
                wire: State.guards.Held(state) && state.isPicture ? "IMAGE" : "*"
              })
            ),
        refused(h, state, { onAnother: Message.ClickedAnother(), onClose: Message.Closed() })
      )
  }
})

export const Drops = DropsNoDeps.pipe(Component.provide([GetOpened.layer, TakeFile.layer]))
