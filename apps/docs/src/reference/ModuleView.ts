/** A module of the library: every export with its words, its declaration and its code. */
import { Array, Schema } from "effect"
import { Command, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { linesOf } from "../engine/tokens.ts"
import { DocsRoute } from "../routes.ts"
import { Sample } from "../ui/Sample.ts"
import { ModuleChoice, Neighbors, routeOf } from "./Around.ts"
import { Caller } from "./CallView.ts"
import { type Export, ModulePage } from "./Data.ts"
import { EntryView } from "./EntryView.ts"
import { LongPage } from "./LongPage.ts"
import { knownAt } from "./Name.ts"
import { PageTitle } from "./PageTitle.ts"
import { fileAt } from "./source.ts"
import { Text } from "./Text.ts"

const Message = UiSchema.TaggedEnum({
  PickedCaller: { caller: Schema.String },
  PickedModule: { module: Schema.String }
})

const isCaller = Schema.is(Caller)

const importOf = ({ from, name }: ModulePage) => {
  const source = `import { ${name} } from "${from}"`
  return { source, lines: linesOf(source, []) }
}

/** The exports by their headings, in the order of the page. */
const grouped = (exports: ReadonlyArray<Export>) =>
  Array.map(Array.dedupe(Array.map(exports, ({ group }) => group)), (title) => ({
    title,
    exports: Array.filter(exports, ({ group }) => group === title)
  }))

const Head = <M>(h: Html.H<M>, page: ModulePage) => {
  const { docs, entry, examples, fences, name, since, source } = page
  return h.header.class("manual-head").children(
    PageTitle(h, {
      title: name,
      href: DocsRoute.Module.href({ params: { entry, module: name } }),
      more: [h.span(`Since ${since}`), h.a.attr("href", fileAt(source)).children("Source")]
    }),
    h.div
      .class("manual-words")
      .children(
        Sample(h, { key: "import", props: { code: importOf(page) } }),
        Text(h, { of: "", document: docs, fences })
      ),
    examples.length > 0 &&
      h.div.class("manual-code").children(
        Array.map(examples, ({ code, title }, index) =>
          h.figure
            .class("example")
            .key(`example-${index}`)
            .children(h.figcaption(title), Sample(h, { key: `example-${index}`, props: { code } }))
        )
      )
  )
}

export const ModuleView = Html.component({
  name: "ModuleView",
  props: Schema.Struct({ page: ModulePage }),
  model: Schema.Struct({ caller: Caller }),
  message: Message
}).make({
  init: () => ({ caller: "TypeScript" as const }),
  update: {
    PickedCaller: ($, { caller }) => (isCaller(caller) ? $.evolve({ caller }) : $.model),
    PickedModule: ($, { module }) => $.run(Router.push(DocsRoute, routeOf(module)).pipe(Command.asNoop))
  },
  view: (h, { caller }) => {
    const { page } = h.props
    const { entry, exports, fences, name, names } = page
    const groups = grouped(exports)
    const providedOf = (each: Export) => knownAt(names, `/reference/${entry}/${name}#${each.name}`).provided
    const sections = Array.map(groups, ({ exports: own, title }) =>
      h.section
        .key(title)
        .class("manual-group")
        .children(
          h.h2(title),
          ...Array.map(own, (each) =>
            EntryView(h, {
              each,
              id: each.name,
              names,
              fences,
              provided: providedOf(each),
              calls: { caller, onCaller: (picked) => Message.PickedCaller({ caller: picked }) }
            })
          )
        )
    )
    return LongPage(h, {
      props: {
        groups: Array.map(groups, ({ exports: own, title }) => ({
          title,
          parts: Array.map(own, ({ name: each }) => ({ id: each, name: each }))
        }))
      },
      slots: {
        beside: ModuleChoice(h, { page, onPick: (module) => Message.PickedModule({ module }) }),
        lead: Head(h, page),
        body: h.div.children(sections, Neighbors(h, page))
      }
    })
  }
})
