import { Array, Schema } from "effect"
import { Command, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { loading } from "./app/Loading.ts"
import { MarkLeaving } from "./app/Leaving.ts"
import { RecallMachine } from "./app/Machine.ts"
import { MachineChoice } from "./app/MachineChoice.ts"
import { Prepare } from "./app/Prepare.ts"
import { TypeHints } from "./app/TypeHints.ts"
import { Connect } from "./comfy/Connect.ts"
import { Drops } from "./open/Drops.ts"
import { Design } from "./pages/Design.ts"
import { Guide, Guides } from "./pages/Guides.ts"
import { Home } from "./pages/Home.ts"
import { Recipe } from "./pages/Recipe.ts"
import { Commands, Errors, Layers, Module, NamePeek, Reference } from "./pages/Reference.ts"
import { Compare, Picture, ToolNode, ToolNodes, Tools } from "./pages/Tools.ts"
import { Workflows } from "./pages/Workflows.ts"
import { Yours } from "./pages/Yours.ts"
import { DocsRoute } from "./routes.ts"
import { Search } from "./search/Search.ts"
import { Tips } from "./ui/Tips.ts"

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: DocsRoute },
  /** The page of the address has what it shows. */
  Prepared: { route: DocsRoute }
})

const sectionOf = DocsRoute.match({
  Home: () => "",
  Workflows: () => "workflows",
  Yours: () => "workflows",
  Recipe: () => "workflows",
  Guides: () => "guides",
  Guide: () => "guides",
  Reference: () => "reference",
  Module: () => "reference",
  Errors: () => "reference",
  Commands: () => "reference",
  Layers: () => "reference",
  Tools: () => "tools",
  ToolNodes: () => "tools",
  ToolNode: () => "tools",
  Compare: () => "tools",
  Picture: () => "tools",
  Design: () => "",
  NotFound: () => ""
})

/** What a page is about. The rest of its address says how someone looks at that. */
const subjectOf = (route: DocsRoute): string =>
  DocsRoute.guards.Yours(route)
    ? DocsRoute.print(route)
    : // From one node to the next, the canvas itself goes along.
      DocsRoute.guards.ToolNode(route)
      ? "a node"
      : DocsRoute.printPath(route)

const sections = [
  { name: "workflows", title: "Workflows", href: () => DocsRoute.Workflows.href() },
  { name: "tools", title: "Tools", href: () => DocsRoute.Tools.href() },
  { name: "guides", title: "Guides", href: () => DocsRoute.Guides.href() },
  { name: "reference", title: "Reference", href: () => DocsRoute.Reference.href() }
]

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: DocsRoute }),
  model: Schema.Struct({
    route: DocsRoute,
    /** The page that is to come, until it has what it shows. */
    next: Schema.NullOr(DocsRoute),
    /** The workflow that the last page was about, for its picture to go back to where it was. */
    from: Schema.NullOr(Schema.String)
  }),
  message: AppMessage
}).make({
  init: ($) => $.set({ route: $.props.route, next: null, from: null }).run(RecallMachine.make().pipe(Command.asNoop)),
  update: {
    ChangedRoute: ($, { route }) =>
      subjectOf($.model.route) === subjectOf(route)
        ? $.evolve({ route, next: null }).run(Command.interrupt(Prepare))
        : $.evolve({ next: route }).run(
            Prepare.make({ route }).pipe(Command.map(() => AppMessage.Prepared({ route })))
          ),
    Prepared: ($, { route }) => {
      const { next, route: last } = $.model
      return next === null || DocsRoute.print(next) !== DocsRoute.print(route)
        ? $.model
        : $.set({
            route,
            next: null,
            from: DocsRoute.guards.Recipe(last) ? last.params.id : null
          }).viewTransition(["page"])
    }
  },
  subscriptions: ({ model }) => [
    Router.subscription(DocsRoute, model.next ?? model.route, (route) => AppMessage.ChangedRoute({ route })),
    model.next !== null && Router.unsettled,
    // Without `Yours`, its address would be one of a recipe that is called "yours".
    Router.prefetch(DocsRoute.subset(["Workflows", "Recipe", "Yours"]), {
      Workflows: (route) => [Router.page(Workflows, { route })],
      Recipe: ({ params }) => [Router.page(Recipe, { id: params.id })],
      Yours: ({ search }) => [Router.page(Yours, { file: search.file })]
    })
  ],
  head: () => [HtmlHead.lang("en"), Head.titleTemplate((title) => `${title} | effect-comfy`)],
  view: (h, { from, next, route }) => {
    const here = sectionOf(route)
    return h.div
      .class("site")
      .attr("aria-busy", next === null ? undefined : "true")
      .onMount(MarkLeaving())
      .children(
        h.a.class("skip").attr("href", "#main").children("Skip to the page"),
        h.header.class("top").children(
          h.a
            .class("home-link")
            .attr("href", DocsRoute.Home.href())
            .children(h.img.attrs({ src: "/icon.svg", alt: "", width: "26", height: "26" }), "effect-comfy"),
          h.nav.attr("aria-label", "Site").children(
            Array.map(sections, ({ href, name, title }) =>
              h.a
                .key(name)
                .attrs({ href: href(), "aria-current": here === name ? "true" : undefined })
                .children(title)
            )
          ),
          h.div
            .class("top-end")
            .children(
              Search(h, { key: "search" }),
              MachineChoice(h, { key: "machine", props: { look: "button" } }),
              h.a.class("top-link").attr("href", "https://github.com/mannyc2/effect-comfy").children("GitHub")
            )
        ),
        h.main.attr("id", "main").children(
          DocsRoute.match(route, {
            Home: () => Home(h, { key: DocsRoute.printPath(route) }),
            Workflows: (asked) =>
              Workflows(h, { key: DocsRoute.printPath(route), props: { route: asked, from: from ?? undefined } }),
            Yours: (asked) => Yours(h, { key: DocsRoute.print(asked), props: { file: asked.search.file } }),
            Recipe: (asked) => Recipe(h, { key: DocsRoute.printPath(asked), props: { id: asked.params.id } }),
            Guides: () => Guides(h, { key: DocsRoute.printPath(route), fallback: loading(h, DocsRoute.print(route)) }),
            Guide: ({ params }) =>
              Guide(h, {
                key: DocsRoute.printPath(route),
                props: { id: params.id },
                fallback: loading(h, DocsRoute.print(route))
              }),
            Reference: (asked) =>
              Reference(h, {
                key: DocsRoute.printPath(route),
                props: { route: asked },
                fallback: loading(h, DocsRoute.print(route))
              }),
            Errors: () => Errors(h, { key: DocsRoute.printPath(route), fallback: loading(h, DocsRoute.print(route)) }),
            Commands: () =>
              Commands(h, { key: DocsRoute.printPath(route), fallback: loading(h, DocsRoute.print(route)) }),
            Layers: (asked) =>
              Layers(h, {
                key: DocsRoute.printPath(route),
                props: { route: asked },
                fallback: loading(h, DocsRoute.print(route))
              }),
            Module: ({ params }) =>
              Module(h, {
                key: DocsRoute.printPath(route),
                props: params,
                fallback: loading(h, DocsRoute.print(route))
              }),
            Tools: (asked) =>
              Tools(h, {
                key: DocsRoute.printPath(route),
                props: { route: asked },
                fallback: loading(h, DocsRoute.print(route))
              }),
            ToolNodes: (asked) =>
              ToolNodes(h, {
                key: DocsRoute.printPath(route),
                props: { route: asked },
                fallback: loading(h, DocsRoute.print(route))
              }),
            ToolNode: (asked) =>
              ToolNode(h, {
                key: subjectOf(route),
                props: { route: asked },
                fallback: loading(h, DocsRoute.print(route))
              }),
            Compare: (asked) =>
              Compare(h, {
                key: DocsRoute.printPath(route),
                props: { route: asked },
                fallback: loading(h, DocsRoute.print(route))
              }),
            Picture: (asked) =>
              Picture(h, {
                key: DocsRoute.printPath(route),
                props: { route: asked },
                fallback: loading(h, DocsRoute.print(route))
              }),
            Design: () => Design(h, { key: DocsRoute.printPath(route), fallback: loading(h, DocsRoute.print(route)) }),
            NotFound: () =>
              h.div
                .class("page")
                .children(
                  h.h1("There is no page here"),
                  h.p.children(
                    "It may have moved. ",
                    h.a.attr("href", DocsRoute.Home.href()).children("Start from the first page"),
                    "."
                  )
                )
          })
        ),
        h.footer
          .class("bottom")
          .children(
            h.p(
              "effect-comfy is an independent open source project under the MIT license. It is not made by Comfy Org."
            ),
            h.ul.children(
              h.li(h.a.attr("href", "/llms.txt").children("llms.txt")),
              h.li(h.a.attr("href", DocsRoute.Design.href()).children("Design")),
              h.li(h.a.attr("href", "https://github.com/mannyc2/effect-comfy").children("GitHub")),
              h.li(h.a.attr("href", "https://www.npmjs.com/package/effect-comfy").children("npm"))
            )
          ),
        TypeHints(h, { key: "types" }),
        Tips(h, { key: "tips" }),
        NamePeek(h, { key: "names" }),
        Connect(h, { key: "connect" }),
        Drops(h, { key: "drops", props: { route } })
      )
  }
})
