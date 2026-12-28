/** All of ComfyUI's nodes: by their names, by what they take and give, and by what leads from one thing to another. */
import { Array, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlHead } from "effect/ui/html"
import { DocsRoute, ToolNodesRoute } from "../../routes.ts"
import { Button } from "../../ui/Button.ts"
import { Nothing } from "../../ui/Nothing.ts"
import { SearchField } from "../../ui/SearchField.ts"
import type { Flows, NodeIndex } from "../nodes/Data.ts"
import { knownOf } from "../nodes/known.ts"
import { GetFlows, GetNodes } from "../nodes/queries.ts"
import { Tools } from "../Tools.ts"
import { Answer } from "./Answer.ts"
import { Bay, type Side as Bays } from "./Bay.ts"
import { List, ListedRef } from "./List.ts"
import { listOf } from "./listing.ts"
import { countWith, mostly, nothing, type Picked, rowsOf, type Types, typesOf } from "./types.ts"
import { type Way, waysIn } from "./ways.ts"

const Side = Schema.Literals(["have", "want"])
const Pointed = Schema.Union([
  Schema.Struct({ on: Schema.Literal("type"), side: Side, type: Schema.String }),
  Schema.Struct({ on: Schema.Literal("node"), name: Schema.String }),
  Schema.Struct({ on: Schema.Literal("way"), way: Schema.Int })
])

const Message = UiSchema.TaggedEnum({
  Arrived: {},
  Typed: { text: Schema.String },
  Picked: { side: Side, type: Schema.optional(Schema.String) },
  LetGo: {},
  Pointed: { pointed: Pointed },
  Left: {},
  /** The rest of the list, which begins with this node. */
  AskedForAll: { next: Schema.String }
})

const ListRef = Html.ref("NodesList", "section")

/** As many as a page of the list has at first. */
const first = 40
/** As many ways as there is room for. */
const most = 7

const found = new WeakMap<Flows, Map<string, ReadonlyArray<Way>>>()
const waysOf = (flows: Flows, index: NodeIndex, have: string, want: string): ReadonlyArray<Way> => {
  const known = found.get(flows) ?? new Map<string, ReadonlyArray<Way>>()
  found.set(flows, known)
  const name = `${have} ${want}`
  const ways = known.get(name) ?? waysIn(flows, index, { have: have === nothing ? undefined : have, want }, most)
  known.set(name, ways)
  return ways
}

/** Says which nodes the list has. */
const wordsOf = (count: number, { have, want }: Picked): string => {
  const isOne = count === 1
  const gives = want === undefined ? "" : `${isOne ? "gives" : "give"} ${want}`
  const takes = `${isOne ? "takes" : "take"} ${have}`
  const does =
    have === nothing
      ? gives === ""
        ? `${isOne ? "needs" : "need"} no wire`
        : `${gives} from nothing`
      : Array.join(have === undefined ? [gives] : gives === "" ? [takes] : [takes, gives], " and ")
  return `${count === 0 ? "No nodes" : isOne ? "One node" : `${count} nodes`} ${does}`
}

/** Says what there is of the type that someone points at, next to what is picked at the other side. */
const readOf = (
  index: NodeIndex,
  types: Types,
  picked: Picked,
  { side, type }: { side: Bays; type: string }
): string => {
  const both = { ...picked, [side]: type }
  const words = wordsOf(countWith(index, both), both)
  const often = (side === "have" ? both.want : both.have) === undefined ? mostly(types, side, type) : []
  return often.length === 0
    ? `${words}.`
    : `${words}, mostly ${side === "have" ? "to make" : "from"} ${Array.join(often, " and ")}.`
}

export const FinderNoDeps = Html.component({
  name: "Finder",
  props: Schema.Struct({ route: ToolNodesRoute }),
  model: Schema.Struct({
    /** The build writes the page without what someone looks for. Only the address in a browser has it. */
    isHere: Schema.Boolean,
    pointed: Schema.NullOr(Pointed),
    isAll: Schema.Boolean
  }),
  message: Message,
  queries: {
    index: { query: GetNodes, args: () => ({}) },
    flows: {
      query: GetFlows,
      args: ({ model, props }) =>
        model.isHere && (props.route.search.have !== undefined || props.route.search.want !== undefined)
          ? {}
          : undefined
    }
  }
}).make({
  init: () => ({ isHere: false, pointed: null, isAll: false }),
  update: {
    Arrived: ($) => $.evolve({ isHere: true }),
    Typed: ($, { text }) =>
      $.evolve({ isAll: false }).run(
        Router.patchSearch(DocsRoute, $.props.route, { find: text === "" ? undefined : text }).pipe(Command.asNoop)
      ),
    Picked: ($, { side, type }) =>
      $.evolve({ isAll: false, pointed: null }).run(
        Router.patchSearch(DocsRoute, $.props.route, side === "have" ? { have: type } : { want: type }).pipe(
          Command.asNoop
        )
      ),
    LetGo: ($) =>
      $.evolve({ isAll: false }).run(
        Router.patchSearch(DocsRoute, $.props.route, { have: undefined, want: undefined }).pipe(Command.asNoop),
        // What was pressed is gone.
        HtmlCommand.focus(ListRef, () => Component.noop, { preventScroll: true })
      ),
    Pointed: ($, { pointed }) => $.evolve({ pointed }),
    Left: ($) => $.evolve({ pointed: null }),
    AskedForAll: ($, { next }) =>
      $.evolve({ isAll: true }).run(
        HtmlCommand.focus(ListedRef.at(next), () => Component.noop, { preventScroll: true })
      )
  },
  subscriptions: ({ queries }) => [
    Subscription.make("arrived", "", () => Stream.succeed(Message.Arrived())),
    AsyncResult.isInitial(queries.index) && Router.unsettled
  ],
  head: () => [
    Head.title("Nodes"),
    HtmlHead.meta({
      name: "description",
      content:
        "All nodes of ComfyUI: find one by its name, by what goes in and comes out, or by what gets you from one thing to another."
    })
  ],
  view: (h, model) =>
    AsyncResult.match(h.queries.index, {
      onInitial: () => h.div.class("viewer is-tool nodes-page"),
      onFailure: () =>
        h.div
          .class("page")
          .children(Nothing(h, { title: "The nodes couldn’t be loaded", words: "Load the page again in a moment." })),
      onSuccess: ({ value: index }) => {
        const { find = "", have, want } = model.isHere ? h.props.route.search : {}
        const { isAll, pointed } = model
        const picked: Picked = { have, want }
        const hasPicked = have !== undefined || want !== undefined
        const types = typesOf(index)
        const list = listOf(index, find, picked)
        const known = knownOf(Option.some(index))
        const ways =
          have === undefined || want === undefined
            ? Option.none()
            : Option.map(AsyncResult.value(h.queries.flows), (flows) => waysOf(flows, index, have, want))
        const way = Option.flatMap(ways, (all) => (pointed?.on === "way" ? Array.get(all, pointed.way) : Option.none()))
        const rows = rowsOf(types, picked)
        return h.div.class("viewer is-tool nodes-page", find !== "" && "is-finding").children(
          h.div.class("nodes-head").children(
            Tools(h, "nodes"),
            h.h1("Nodes"),
            h.p.children("Find the ComfyUI node you need, by name or by what goes in and comes out."),
            SearchField(h, {
              name: "Find a node",
              value: find,
              placeholder: "Find a node",
              large: true,
              onType: (text) => Message.Typed({ text })
            })
          ),
          h.div.class("table canvas-scope").children(
            h.div.class("bay-room").children(
              Bay(h, {
                rows,
                others: Array.difference(types.rare, rows),
                turns: types.turns,
                picked,
                countOf: (side, type) => countWith(index, { ...picked, [side]: type }),
                pointed,
                node: pointed?.on === "node" ? known.entryOf(pointed.name) : Option.none(),
                ways,
                known,
                handlers: {
                  onPick: (side, type) => Message.Picked({ side, type }),
                  onPoint: (each) => Message.Pointed({ pointed: each }),
                  onLeave: Message.Left()
                }
              })
            ),
            h.div
              .class("bay-strip")
              .attr("aria-live", "polite")
              .children(
                Option.match(ways, {
                  onNone: () => [
                    h.p
                      .key("says")
                      .class("bay-says")
                      // Someone who comes along the types by the keyboard hears each of them already.
                      .attr("aria-live", "off")
                      .children(
                        pointed?.on === "type"
                          ? readOf(index, types, picked, pointed)
                          : "Each curve links what nodes take to what they give, thicker where workflows here use them more. Pick a type on each side to see the chains between them."
                      )
                  ],
                  onSome: (all) => Answer(h, { from: have ?? "", to: want ?? "", ways: all, way, direct: list.length })
                })
              )
          ),
          h.section
            .ref(ListRef)
            .class("nodes-list")
            .attrs({ "aria-label": "What goes with it", tabindex: "-1" })
            .children(
              (hasPicked || find !== "") &&
                h.p
                  .key("words")
                  .class("listed-words")
                  .children(
                    hasPicked
                      ? wordsOf(list.length, picked)
                      : list.length === 0
                        ? "No node is called that"
                        : list.length === 1
                          ? "One node"
                          : `${list.length} nodes`,
                    hasPicked && Button(h, { look: "word", onPress: Message.LetGo() }).children("Show all")
                  ),
              List(h, {
                entries: isAll ? list : Array.take(list, first),
                find,
                onPoint: (name) => Message.Pointed({ pointed: { on: "node", name } }),
                onLeave: Message.Left()
              }),
              !isAll &&
                Option.getOrNull(
                  Option.map(Array.get(list, first), ({ name: next }) =>
                    Button(h, { look: "outline", onPress: Message.AskedForAll({ next }) }).children(
                      `Show all ${list.length.toLocaleString("en")}`
                    )
                  )
                )
            )
        )
      }
    })
})

export const Finder = FinderNoDeps.pipe(Component.provide([GetNodes.layer, GetFlows.layer]))
