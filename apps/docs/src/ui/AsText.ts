/** A page as Markdown, to read elsewhere or to hand to an agent: a button that opens what can be done with it. */
import { Array, Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { Menu } from "effect/ui/kit"
import { Icon } from "./Icon.ts"
import { NotCopied } from "./WriteText.ts"

/** Where the Markdown of the page at an address is. */
const textOf = (href: string) => `${href}.md`

/** Tells who reads the page's head where its Markdown is. */
export const alternate = (href: string) =>
  HtmlHead.link({ rel: "alternate", type: "text/markdown", href: textOf(href) })

/** Puts the Markdown on the clipboard, and gives whether that went well. */
const CopyPage = Command.make("CopyPage", { args: { href: Schema.String } }, ({ href }) =>
  Effect.tryPromise({
    try: () => {
      // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Safari takes only what it is given during the press, which can be a promise
      const text = fetch(href).then((response) => (response.ok ? response.blob() : Promise.reject(response.status)))
      return navigator.clipboard.write([
        new ClipboardItem({ "text/plain": text.then((blob) => blob.slice(0, blob.size, "text/plain")) })
      ])
    },
    catch: (cause) => new NotCopied({ cause })
  }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  )
)

const Rest = Command.make("Rest", {}, () => Effect.sleep("1.6 seconds"))

const Message = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  Picked: { value: Schema.String },
  Finished: { isCopied: Schema.Boolean },
  Rested: {}
})

const words = { Ready: "Markdown", Copied: "Copied", Failed: "It could not be copied" } as const
const icons = { Ready: "page", Copied: "check", Failed: "alert" } as const
const items = [
  { value: "copy", label: "Copy as Markdown" },
  { value: "open", label: "Open as Markdown" }
] as const

export const AsText = Html.component({
  name: "AsText",
  props: Schema.Struct({ href: Schema.String }),
  model: Schema.Struct({ open: Schema.Boolean, copy: Schema.Literals(["Ready", "Copied", "Failed"]) }),
  message: Message,
  // Nothing takes the word away again for someone who comes back.
  restore: false
}).make({
  init: () => ({ open: false, copy: "Ready" as const }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    // The other one is a link, and goes there by itself.
    Picked: ($, { value }) =>
      value === "copy"
        ? $.run(
            CopyPage.make({ href: textOf($.props.href) }).pipe(
              Command.map((isCopied) => Message.Finished({ isCopied }))
            )
          )
        : $.model,
    Finished: ($, { isCopied }) =>
      $.evolve({ copy: isCopied ? "Copied" : "Failed" }).run(Rest.make().pipe(Command.map(() => Message.Rested()))),
    Rested: ($) => $.evolve({ copy: "Ready" })
  },
  view: (h, { copy, open }) =>
    Menu(h, {
      props: { open, items: Array.fromIterable(items), modal: false, sideOffset: 6, align: "end" },
      onEmit: {
        RequestedOpen: () => Message.RequestedOpen(),
        RequestedClose: () => Message.RequestedClose(),
        Picked: ({ value }) => Message.Picked({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined
      },
      view: (menu) =>
        h.span.class("as-text").children(
          menu
            .trigger({ element: h.button.class("button button-outline button-small button-with-icon as-text-open") })
            .children(
              Icon(h, icons[copy]),
              h.span.attr("aria-live", "polite").children(words[copy]),
              h.span.class("as-text-down").children(Icon(h, "down"))
            ),
          menu.positioner(h.div.class("popup-place")).children(
            menu.popup(h.div.class("popup").attr("aria-label", "This page as Markdown")).children(
              Array.map(items, ({ label, value }) =>
                value === "copy"
                  ? menu.item({ element: h.div.class("as-text-item"), value }).children(Icon(h, "copy"), label)
                  : menu
                      .linkItem({
                        element: h.a
                          .class("as-text-item")
                          .attrs({ href: textOf(h.props.href), rel: "alternate", type: "text/markdown" }),
                        value
                      })
                      .children(Icon(h, "page"), label)
              )
            )
          )
        )
    })
})
