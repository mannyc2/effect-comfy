/** A page as Markdown, to read elsewhere or to hand to an agent: a link to it, and a button that copies it. */
import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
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
  ClickedCopy: {},
  Finished: { isCopied: Schema.Boolean },
  Rested: {}
})

const words = { Ready: "Copy page", Copied: "Copied", Failed: "It could not be copied" } as const

export const AsText = Html.component({
  name: "AsText",
  props: Schema.Struct({ href: Schema.String }),
  model: Schema.Struct({ copy: Schema.Literals(["Ready", "Copied", "Failed"]) }),
  message: Message
}).make({
  init: () => ({ copy: "Ready" as const }),
  update: {
    ClickedCopy: ($) =>
      $.run(
        CopyPage.make({ href: textOf($.props.href) }).pipe(Command.map((isCopied) => Message.Finished({ isCopied })))
      ),
    Finished: ($, { isCopied }) =>
      $.evolve({ copy: isCopied ? "Copied" : "Failed" }).run(Rest.make().pipe(Command.map(() => Message.Rested()))),
    Rested: ($) => $.evolve({ copy: "Ready" })
  },
  view: (h, { copy }) =>
    h.span
      .class("as-text")
      .children(
        h.a.attrs({ href: textOf(h.props.href), rel: "alternate", type: "text/markdown" }).children("Markdown"),
        h.button
          .attrs({ type: "button", "aria-live": "polite" })
          .on("click", Message.ClickedCopy())
          .children(words[copy])
      )
})
