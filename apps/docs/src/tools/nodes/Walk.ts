/**
 * A node, what people connect it with, and the way from one node to the next:
 * what someone picks comes to the middle, and what they were at stays at the
 * other end of its wire.
 */
import { Array, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlHead, HtmlSubscription } from "effect/ui/html"
import { Point } from "../../data/Doc.ts"
import { DocsRoute, ToolNodeRoute } from "../../routes.ts"
import { Cable } from "../../ui/Cable.ts"
import { jsonOf } from "../../value/json.ts"
import { About } from "./About.ts"
import { Around } from "./Around.ts"
import { Centre } from "./Centre.ts"
import type { More, Pill } from "./board.ts"
import { type Chain, goTo, openInputs, parse, pick, print } from "./chain.ts"
import type { Flows, NodeCard } from "./Data.ts"
import { templatesWith } from "./finding.ts"
import { knownOf } from "./known.ts"
import { duration } from "./motion.ts"
import { OpenChain } from "./opening.ts"
import { Fetch, GetFlows, GetNode, GetNodes } from "./queries.ts"
import { firstOf, Shown, shownOf, stillOf, wayOf } from "./shown.ts"
import { Strip } from "./Strip.ts"

/** The socket that someone wants to see all of, and the class that has it. */
const OpenedOn = Schema.Struct({
  on: Schema.String,
  side: Schema.Literals(["inputs", "outputs"]),
  key: Schema.String
})
type OpenedOn = typeof OpenedOn.Type

/** An input that someone points at on the sheet, and the place there that its cable starts from. */
const Linked = Schema.Struct({ key: Schema.String, from: Schema.String })

const Message = UiSchema.TaggedEnum({
  Arrived: {},
  Changed: {},
  Ticked: { delta: Schema.Finite },
  FoundWidth: { isNarrow: Schema.Boolean },
  AskedForLess: { isLess: Schema.Boolean },
  Pointed: { id: Schema.String, name: Schema.NullOr(Schema.String) },
  PointedAtInput: Linked.fields,
  Left: {},
  Opened: { opened: Schema.NullOr(OpenedOn) },
  /** To a node of the way, for an input of it. */
  WentTo: { node: Schema.Int, key: Schema.String },
  AskedForWorkbench: {},
  WasHanded: { isLost: Schema.Boolean }
})

const Model = Schema.Struct({
  /** The build writes the page without a way. Only the address in a browser has one. */
  isHere: Schema.Boolean,
  isNarrow: Schema.Boolean,
  isLess: Schema.Boolean,
  /** Someone is about to go somewhere, or has. */
  isWalking: Schema.Boolean,
  opened: Schema.NullOr(OpenedOn),
  from: Schema.NullOr(Shown),
  to: Schema.NullOr(Shown),
  ms: Schema.Finite,
  /** How far the canvas has moved in all. */
  moved: Point,
  pointed: Schema.NullOr(Schema.String),
  linked: Schema.NullOr(Linked),
  /** The workbench didn't get it. */
  isLost: Schema.Boolean
})

const nodeHref = (chain: Chain): string =>
  DocsRoute.ToolNode.href({
    params: { name: Option.getOrElse(Array.get(chain.nodes, chain.at), () => "") },
    search: print(chain)
  })
const pickHref = (chain: Chain, { picked }: Pill): string => nodeHref(pick(chain, picked))

/** What is too rare for the canvas is in the list of all nodes. */
const allHref = ({ side, type }: More): string =>
  DocsRoute.ToolNodes.href({ search: side === "inputs" ? { want: type } : { have: type } })

const typeOf = ({ fields, inputs }: NodeCard, key: string): string =>
  Option.match(
    Array.findFirst([...inputs, ...fields], (each) => each.key === key),
    { onNone: () => "*", onSome: ({ type }) => type }
  )

const openedOn = (opened: OpenedOn | null, name: string): OpenedOn | null => (opened?.on === name ? opened : null)

const seenBy = new WeakMap<Flows, Map<string, ReturnType<typeof templatesWith>>>()
/** Who goes the same way. */
const seenOn = (chain: Chain, card: NodeCard, flows: Option.Option<Flows>) =>
  chain.nodes.length === 1
    ? Option.some({ count: card.flows, templates: card.used })
    : Option.map(flows, (each) => {
        const known = seenBy.get(each) ?? new Map<string, ReturnType<typeof templatesWith>>()
        seenBy.set(each, known)
        const name = print({ ...chain, at: 0 }).chain ?? ""
        const found = known.get(name) ?? templatesWith(chain, each)
        known.set(name, found)
        return { count: found.length, templates: Array.take(found, 8) }
      })

export const WalkNoDeps = Html.component({
  name: "Walk",
  props: Schema.Struct({ route: ToolNodeRoute }),
  model: Model,
  message: Message,
  queries: {
    node: { query: GetNode, args: ({ props }) => ({ name: props.route.params.name }) },
    index: { query: GetNodes, args: ({ model }) => (model.isHere ? {} : undefined) },
    flows: {
      query: GetFlows,
      args: ({ model, props }) => (model.isWalking || props.route.search.chain !== undefined ? {} : undefined)
    }
  }
}).make({
  init: () => ({
    isHere: false,
    isNarrow: false,
    isLess: false,
    isWalking: false,
    opened: null,
    from: null,
    to: null,
    ms: 0,
    moved: { x: 0, y: 0 },
    pointed: null,
    linked: null,
    isLost: false
  }),
  update: {
    Arrived: ($) => $.evolve({ isHere: true }),
    Changed: ($) => {
      const { isHere, isLess, isNarrow, moved, opened, to } = $.model
      const { node } = $.queries
      const { params, search } = $.props.route
      if (!AsyncResult.isSuccess(node) || node.value.name !== params.name || !isHere) {
        return $.model
      }
      const next = shownOf(node.value, parse(params.name, search), {
        isNarrow,
        opened: openedOn(opened, params.name),
        index: AsyncResult.value($.queries.index)
      })
      const last = to ?? firstOf(node.value)
      if (last.version === next.version) {
        return to === null || last.isNamed !== next.isNamed ? $.evolve({ to: next }) : $.model
      }
      // Someone who comes with a way in the address is there already.
      const way = to === null ? { x: 0, y: 0 } : wayOf(last.board, next.board)(duration).moved
      return $.evolve({
        from: isLess || to === null ? null : last,
        to: next,
        ms: 0,
        moved: { x: moved.x + way.x, y: moved.y + way.y },
        pointed: null,
        linked: null
      })
    },
    Ticked: ($, { delta }) => {
      // A page that was out of sight goes on from where it was.
      const ms = $.model.ms + Math.min(delta, 100)
      return $.evolve(ms >= duration ? { ms: 0, from: null } : { ms })
    },
    FoundWidth: ($, { isNarrow }) => $.evolve({ isNarrow }),
    AskedForLess: ($, { isLess }) => $.evolve({ isLess, ...(isLess && { from: null }) }),
    Pointed: ($, { id, name }) => {
      const next = $.evolve({ pointed: id, isWalking: true })
      return name === null ? next : next.run(Fetch.make({ name }).pipe(Command.asNoop))
    },
    PointedAtInput: ($, linked) => $.evolve({ pointed: `inputs/${linked.key}`, linked }),
    Left: ($) => $.evolve({ pointed: null, linked: null }),
    Opened: ($, { opened }) => $.evolve({ opened }),
    WentTo: ($, { key, node }) => {
      const chain = goTo(parse($.props.route.params.name, $.props.route.search), node)
      const name = Option.getOrElse(Array.get(chain.nodes, node), () => "")
      return $.evolve({ opened: { on: name, side: "inputs", key } }).run(
        Router.push(DocsRoute, DocsRoute.ToolNode({ params: { name }, search: print(chain) })).pipe(Command.asNoop)
      )
    },
    AskedForWorkbench: ($) =>
      $.set($.model).run(
        OpenChain.make({ chain: parse($.props.route.params.name, $.props.route.search) }).pipe(
          Command.match({
            onSuccess: () => Message.WasHanded({ isLost: false }),
            onFailure: () => Message.WasHanded({ isLost: true })
          })
        )
      ),
    WasHanded: ($, { isLost }) => $.evolve({ isLost })
  },
  subscriptions: ({ model, props, queries }) => [
    Subscription.make("arrived", "", () => Stream.succeed(Message.Arrived())),
    Subscription.make(
      "changed",
      Array.join(
        [
          DocsRoute.print(props.route),
          Option.match(AsyncResult.value(queries.node), { onNone: () => "", onSome: ({ name }) => name }),
          `${AsyncResult.isSuccess(queries.index)}`,
          model.opened === null ? "" : `${model.opened.on}/${model.opened.side}/${model.opened.key}`,
          `${model.isNarrow}`,
          `${model.isHere}`
        ],
        " "
      ),
      () => Stream.succeed(Message.Changed())
    ),
    HtmlSubscription.onMediaQuery("(max-width: 62rem)", (isNarrow) => Message.FoundWidth({ isNarrow })),
    HtmlSubscription.onMediaQuery("(prefers-reduced-motion: reduce)", (isLess) => Message.AskedForLess({ isLess })),
    model.from !== null && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta })),
    AsyncResult.isInitial(queries.node) && Router.unsettled
  ],
  head: ({ props, queries }) =>
    Option.match(AsyncResult.value(queries.node), {
      onNone: () => [Head.title(props.route.params.name)],
      onSome: ({ text, title }) => [
        Head.title(title),
        HtmlHead.meta({
          name: "description",
          content: `${title}, a ComfyUI node: what it takes and gives, what people set it to, and what they connect it with.${text === undefined ? "" : ` ${text}`}`
        })
      ]
    }),
  view: (h, model) =>
    AsyncResult.match(h.queries.node, {
      onInitial: () => h.div.class("viewer is-tool"),
      onFailure: () =>
        h.div
          .class("page")
          .children(
            h.h1("There is no such node, or it did not load"),
            h.p.children(h.a.attr("href", DocsRoute.ToolNodes.href()).children("Find one"))
          ),
      onSuccess: ({ value }) => {
        const { from, linked, ms, moved, pointed } = model
        const { board, chain } = model.to ?? firstOf(value)
        const { card } = board
        const moment = from === null ? stillOf(board) : wayOf(from.board, board)(ms)
        const rest = from === null ? { x: 0, y: 0 } : wayOf(from.board, board)(duration).moved
        const known = knownOf(AsyncResult.value(h.queries.index))
        return h.div.class("viewer is-tool").children(
          h.div.class("sheet").children(
            About(h, {
              card,
              handlers: {
                onPoint: (key, place) => Message.PointedAtInput({ key, from: place }),
                onLeave: Message.Left()
              }
            })
          ),
          h.div.class("table canvas-scope").children(
            h.div
              .key("walk")
              .class("walk", model.isHere && "is-here")
              .onMount(
                Centre({
                  on: `${card.name} ${chain.at} ${model.isNarrow}`,
                  isLess: model.isLess,
                  isStill: from === null
                })
              )
              .style({
                "--gx": (moved.x - rest.x + moment.moved.x).toFixed(1),
                "--gy": (moved.y - rest.y + moment.moved.y).toFixed(1)
              })
              .children(
                Around(h, {
                  moment,
                  pointed,
                  linked: linked?.key ?? null,
                  isStill: from === null,
                  hrefOf: (pill) => pickHref(chain, pill),
                  allHref,
                  handlers: {
                    onPoint: (id, name) => Message.Pointed({ id, name }),
                    onLeave: Message.Left(),
                    onOpen: (opened) =>
                      Message.Opened({ opened: opened === null ? null : { on: card.name, ...opened } })
                  }
                })
              ),
            h.div.key("strip").children(
              Strip(h, {
                chain,
                known,
                open: openInputs(chain, known.needsOf),
                seen: seenOn(chain, card, AsyncResult.value(h.queries.flows)),
                isOpening: h.isRunning(OpenChain),
                isLost: model.isLost,
                isLess: model.isLess,
                onOpen: ({ key, node }) => Message.WentTo({ node, key }),
                onWorkbench: Message.AskedForWorkbench()
              })
            )
          ),
          Cable(h, {
            from: linked === null ? ":not(*)" : `[data-cable=${jsonOf(linked.from)}]`,
            to: Option.map(Option.fromNullishOr(linked), ({ key }) => `[data-end=${jsonOf(key)}]`),
            wire: linked === null ? "" : typeOf(card, linked.key)
          })
        )
      }
    })
})

export const Walk = WalkNoDeps.pipe(
  Component.provide([
    Layer.provideMerge(Layer.mergeAll(Fetch.layer, OpenChain.layer), GetNode.layer),
    GetNodes.layer,
    GetFlows.layer
  ])
)
