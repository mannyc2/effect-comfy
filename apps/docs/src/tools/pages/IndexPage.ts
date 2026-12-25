/**
 * The way into the tools. Each does something here already: nodes are found at
 * the left, and a workflow on the canvas is wired to what can be done with it.
 * A file that someone drops on the page takes the place of ours.
 */
import { Option, Schema, String } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { ChooseFile } from "../../open/ChooseFile.ts"
import { DocsRoute, ToolsRoute } from "../../routes.ts"
import { buttonClass } from "../../ui/Button.ts"
import { Pick } from "../../ui/Pick.ts"
import { SearchField } from "../../ui/SearchField.ts"
import { List } from "../finder/List.ts"
import { GetMatches } from "../index/matches.ts"
import { GetMaterial, type Material, usual } from "../index/Material.ts"
import { Tools as Does, Wire, WorkflowSocket } from "../index/Nodes.ts"
import { whyNot } from "../opensFirst.ts"
import { Which } from "../Which.ts"

const Side = Schema.Literals(["have", "want"])

const Message = UiSchema.TaggedEnum({
  Typed: { text: Schema.String },
  PickedType: { side: Side, type: Schema.String },
  PickedWorkflow: { id: Schema.String },
  /** Nothing here follows a node that someone points at. */
  Pointed: {}
})

/** What people most often turn into something else. The finder has all of them. */
const types = ["IMAGE", "MASK", "VIDEO", "AUDIO", "STRING", "LATENT", "CONDITIONING", "MODEL", "MESH"]
const typeOptions = types.map((type) => ({ value: type, label: type }))

export const ToolsNoDeps = Html.component({
  name: "Tools",
  props: Schema.Struct({ route: ToolsRoute }),
  model: Schema.Struct({ find: Schema.String, have: Schema.String, want: Schema.String }),
  message: Message,
  queries: {
    matches: {
      query: GetMatches,
      args: ({ model: { find, have, want } }) => (String.trim(find) === "" ? { find: "", have, want } : { find })
    },
    material: { query: GetMaterial, args: ({ props: { route } }) => ({ id: route.search.file ?? usual }) }
  }
}).make({
  init: () => ({ find: "", have: "IMAGE", want: "MASK" }),
  update: {
    Typed: ($, { text }) => $.evolve({ find: text }),
    PickedType: ($, { side, type }) => $.evolve({ find: "", [side]: type }),
    PickedWorkflow: ($, { id }) =>
      $.run(Router.push(DocsRoute, DocsRoute.Tools({ search: { file: id } })).pipe(Command.asNoop)),
    Pointed: ($) => $.model
  },
  head: () => [
    Head.title("Tools"),
    HtmlHead.meta({
      name: "description",
      content:
        "Find one of ComfyUI’s nodes, make a picture of a workflow, compare two of them, or open yours with its code."
    })
  ],
  view: (h, { find, have, want }) => {
    const isFinding = String.trim(find) !== ""
    const matches = AsyncResult.value(h.queries.matches)
    const { material } = h.queries

    const Type = (side: typeof Side.Type, value: string) =>
      Pick(h, {
        key: side,
        props: { name: side === "have" ? "What you have" : "What you need", value, options: typeOptions },
        onEmit: { Picked: ({ value: type }) => Message.PickedType({ side, type }) }
      })
    const Finding = h.div.class("tools-find").children(
      h.h1("Tools"),
      SearchField(h, {
        name: "Find a node",
        value: find,
        placeholder: "Find a node",
        large: true,
        onType: (text) => Message.Typed({ text })
      }),
      h.p
        .class("tools-turn", isFinding && "is-off")
        .children("Or one that turns ", Type("have", have), " into ", Type("want", want)),
      Option.match(matches, {
        onNone: () => h.div.key("wait").class("tools-wait"),
        onSome: ({ count, entries }) =>
          h.div
            .key("found")
            .class("tools-found")
            .children(
              List(h, { entries, find, onPoint: () => Message.Pointed(), onLeave: Message.Pointed() }),
              h.p.children(
                count === 0 && "There is none. ",
                h.a
                  .attr(
                    "href",
                    DocsRoute.ToolNodes.href({
                      search: count === 0 ? {} : isFinding ? { find: String.trim(find) } : { have, want }
                    })
                  )
                  .children(count === 0 ? "See all nodes" : count > entries.length ? `See all ${count}` : "See them on the canvas")
              )
            )
      })
    )

    const Yours = (found: Option.Option<Material>, why: string) =>
      h.div
        .class("tool-node is-workflow")
        .children(
          Option.match(found, {
            onNone: () => h.span.key("none").class("tool-title").children("Your workflow"),
            onSome: ({ id, title }) =>
              h.div
                .key("some")
                .class("tool-title")
                .children(
                  Which(h, {
                    key: "which",
                    props: { id, title },
                    onEmit: { Picked: ({ id: picked }) => Message.PickedWorkflow({ id: picked }) }
                  })
                )
          }),
          h.div.class("tool-body").children(
            Option.match(
              Option.flatMapNullishOr(found, ({ result }) => result),
              {
                onNone: () => h.span.key("room").class("drop-room").children(why),
                onSome: ({ href }) => h.img.key("made").class("tools-made").attrs({ src: href, alt: "" })
              }
            ),
            ChooseFile(h, { key: "choose", props: { class: buttonClass() }, slots: { inside: "Choose a file" } }),
            h.p.class("tools-hint").children("Or drop one anywhere on this page. It stays in this browser.")
          ),
          WorkflowSocket(h)
        )

    const Working = AsyncResult.match(material, {
      onInitial: () => h.div.key("wait").class("tools-graph").children(Yours(Option.none(), "Reading it")),
      onFailure: (result) =>
        h.div
          .key("failed")
          .class("tools-graph")
          .children(
            Yours(
              Option.none(),
              whyNot(AsyncResult.error(result))
            )
          ),
      onSuccess: ({ value }) =>
        h.div
          .key("graph")
          .class("tools-graph")
          .children(
            Yours(Option.some(value), "It has no picture with it"),
            Does(h, value),
            Wire(h, "draw"),
            value.near !== null && Wire(h, "compare"),
            Wire(h, "open")
          )
    })
    const file = AsyncResult.isSuccess(material) ? material.value.file : null

    return h.div.class("tools-page").children(
      h.div.class("tools-paper").children(Finding),
      h.section
        .class("tools-canvas canvas-scope")
        .attr("aria-labelledby", "workflow")
        .children(
          h.h2
            .attrs({ id: "workflow", "aria-live": "polite" })
            .children(file === null ? "Or bring a workflow" : `What do you want to do with ${file}?`),
          Working
        )
    )
  }
})

export const Tools = ToolsNoDeps.pipe(Component.provide([GetMatches.layer, GetMaterial.layer]))
