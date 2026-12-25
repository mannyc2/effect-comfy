/** A sheet over the page, for what someone does with the thing the page is about. */
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Dialog } from "effect/ui/kit"
import { buttonClass, type ButtonLooks } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { iconButton } from "./IconButton.ts"

interface SheetOptions<M, R> {
  readonly key: string
  readonly open: boolean
  readonly title: string
  /** As wide as a question with its answers, and as high as what is on it. */
  readonly small?: boolean | undefined
  readonly onClose: M
  /** What is on it. It is asked for only while the sheet is open. */
  readonly body: () => View.Content<M, R>
}

type Opener<M> =
  | {
      /** The button that opens it. */
      readonly button: ButtonLooks & { readonly words: string }
      readonly onOpen: M
    }
  | {
      /** Without one, something else opens it, and the focus goes back there. */
      readonly button?: undefined
      readonly onOpen?: M | undefined
    }

export const Sheet = <M, R = never>(h: Html.H<M>, options: SheetOptions<M, R> & Opener<M>) => {
  const { body, button, key, onClose, onOpen, open, small = false, title } = options
  return Dialog(h, {
    key,
    props: { open },
    onEmit: { RequestedOpen: () => onOpen, RequestedClose: () => onClose, Settled: () => undefined },
    view: (dialog) =>
      h.div
        .class("sheet-opener")
        .children(
          button !== undefined &&
            dialog
              .trigger(h.button.class(buttonClass(button)))
              .children(button.icon !== undefined && Icon(h, button.icon), button.words),
          dialog
            .portal(h.div)
            ?.children(
              dialog.backdrop(h.div.class("sheet-back")),
              dialog
                .viewport(h.div.class("sheet-window"))
                .children(
                  dialog
                    .popup(h.div.class("sheet-over", small && "is-small"))
                    .children(
                      h.div
                        .class("sheet-head")
                        .children(
                          dialog.title(h.h2).children(title),
                          dialog.close(iconButton(h, { name: "Close" })).children(Icon(h, "close"))
                        ),
                      body()
                    )
                )
            )
        )
  })
}
