/** The commands of `comfy`: what each does, what it takes, and one call of it. */
import { Array, Schema, String } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { shellLines } from "../../engine/shell.ts"
import { DocsRoute } from "../../routes.ts"
import { Heading } from "../../ui/Heading.ts"
import { Sample } from "../../ui/Sample.ts"
import { BackToAll } from "../Around.ts"
import { type Command, type CommandsData, type Flag, Written } from "../Data.ts"
import { LongPage } from "../LongPage.ts"
import { NameLink, Says } from "../Name.ts"
import { alternate } from "../../ui/AsText.ts"
import { PageTitle } from "../PageTitle.ts"
import { GetCommands } from "../queries.ts"
import { Text } from "../Text.ts"
import { untilRead } from "../waiting.ts"

const install = "npm install --global effect-comfy-cli"

/** The last word, for a list whose heading says the rest. */
const shortName = (name: string) => String.replace(name, /^.* /, "")

const FlagView = <M>(h: Html.H<M>, { choices = [], name, required, says, takes }: Flag) =>
  h.div
    .key(name)
    .class("member")
    .children(
      h.dt.children(
        h.code.class("member-name").children(name),
        takes !== undefined && [" ", h.code.class("flag-takes").children(takes)],
        choices.length > 0 && [
          " ",
          h.code
            .class("flag-takes")
            .children(
              Array.flatMap(choices, (choice, index) => [
                ...(index === 0 ? [] : [h.span.class("flag-or").children(" | ")]),
                choice
              ])
            )
        ],
        required && !String.startsWith(name, "<") && h.span.class("flag-required").children("required")
      ),
      says.length > 0 && h.dd.children(Says(h, says))
    )

const FlagList = <M>(h: Html.H<M>, flags: ReadonlyArray<Flag>) =>
  h.dl
    .class("flags")
    .children(
      Array.map(
        [...Array.filter(flags, ({ required }) => required), ...Array.filter(flags, ({ required }) => !required)],
        (flag) => FlagView(h, flag)
      )
    )

const WrittenFile = <M>(
  h: Html.H<M>,
  { content, key, name }: { readonly key: string; readonly name: string; readonly content: Written }
) =>
  Written.match(content, {
    Text: ({ code }) => Sample(h, { key, props: { code, file: name } }),
    Picture: ({ height, src, width }) =>
      h.figure
        .key(key)
        .class("drawn")
        .children(
          h.figcaption(name),
          h.img.attrs({
            src,
            width: `${width}`,
            height: `${height}`,
            alt: "The workflow as the editor shows it, in a window of its own",
            loading: "lazy"
          })
        )
  })

const CommandView = <M>(h: Html.H<M>, command: Command) => {
  const { calls, docs, example, flags, id, name, printed, wrote } = command
  return h.section
    .key(id)
    .class("entry")
    .attrs({ id, "data-part": id })
    .children(
      h.div
        .class("entry-words")
        .children(
          h.div
            .class("entry-head")
            .children(
              Heading(h, { level: 3, id, words: `comfy ${name}` }),
              calls !== undefined &&
                h.p.class("entry-meta").children(h.span.children("Calls ", h.code.children(NameLink(h, calls)))),
              Text(h, { of: id, document: docs, fences: {} })
            ),
          flags.length > 0 && h.div.class("entry-facts").children(FlagList(h, flags))
        ),
      h.div
        .class("entry-code")
        .children(
          example !== undefined &&
            h.div
              .class("entry-uses")
              .children(
                Sample(h, { key: `example-${id}`, props: { code: example } }),
                printed !== undefined &&
                  h.div
                    .class("call-result")
                    .children(h.h4("What it prints"), Sample(h, { key: `printed-${id}`, props: { code: printed } })),
                ...Array.map(wrote, ({ content, name: file }) =>
                  WrittenFile(h, { key: `wrote-${id}-${file}`, name: file, content })
                )
              )
        )
    )
}

const Lead = <M>(h: Html.H<M>, { says }: CommandsData) =>
  h.header.class("manual-head").children(
    PageTitle(h, { title: "comfy", href: DocsRoute.Commands.href() }),
    h.div.class("manual-words").children(
      h.p.class("manual-lead").children(Says(h, says), "."),
      h.p.children("The examples ran on a fake ComfyUI, so the times in them are made up."),
      Sample(h, {
        key: "install",
        props: { code: { source: install, lines: shellLines(install) } }
      })
    )
  )

const Others = <M>(h: Html.H<M>, { shared, variables }: CommandsData) => [
  ...Array.map(shared, ({ flags, title }) =>
    h.section
      .key(title)
      .class("manual-group")
      .attrs({ id: placeOf(title), "data-part": placeOf(title) })
      .children(h.h2(title), h.div.class("flags-alone").children(FlagList(h, flags)))
  ),
  h.section
    .key("environment")
    .class("manual-group")
    .attrs({ id: "environment", "data-part": "environment" })
    .children(
      h.h2("From the environment"),
      h.div.class("flags-alone").children(
        h.dl.class("flags").children(
          Array.map(variables, ({ name, says }) =>
            h.div
              .key(name)
              .class("member")
              .children(h.dt.children(h.code.class("member-name").children(name)), h.dd.children(Says(h, says)))
          )
        )
      )
    )
]

const placeOf = (title: string) => String.replaceAll(String.toLowerCase(title), /[^a-z]+/g, "-")

export const CommandsNoDeps = Html.component({
  name: "Commands",
  model: Schema.Null,
  message: Schema.Never,
  queries: { commands: { query: GetCommands, args: () => ({}) } }
}).make({
  init: () => null,
  update: ($) => $.model,
  subscriptions: ({ queries }) => [untilRead(queries.commands)],
  head: () => [
    Head.title("The comfy command"),
    HtmlHead.meta({
      name: "description",
      content: "Every command of comfy, the ComfyUI command line of effect-comfy, with its flags and an example."
    }),
    alternate(DocsRoute.Commands.href())
  ],
  view: (h) =>
    AsyncResult.match(h.queries.commands, {
      onInitial: () => h.div.class("page"),
      onFailure: () => h.div.class("page").children(h.h1("comfy"), h.p("The commands could not be read.")),
      onSuccess: ({ value }) => {
        const { groups, shared } = value
        const sections = Array.map(groups, ({ commands, title }) =>
          h.section
            .key(title)
            .class("manual-group")
            .children(h.h2(title), ...Array.map(commands, (command) => CommandView(h, command)))
        )
        return LongPage(h, {
          props: {
            groups: [
              ...Array.map(groups, ({ commands, title }) => ({
                title,
                parts: Array.map(commands, ({ id, name }) => ({ id, name: shortName(name) }))
              })),
              {
                title: "For all of them",
                parts: [
                  ...Array.map(shared, ({ title }) => ({ id: placeOf(title), name: title })),
                  { id: "environment", name: "From the environment" }
                ]
              }
            ]
          },
          slots: {
            beside: BackToAll(h),
            lead: Lead(h, value),
            body: h.div.children(sections, Others(h, value))
          }
        })
      }
    })
})

export const Commands = CommandsNoDeps.pipe(Component.provide(GetCommands.layer))
