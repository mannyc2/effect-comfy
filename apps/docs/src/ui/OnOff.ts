/** Something that is on or off, and takes effect at once. */
import type { Html } from "effect/ui/html"
import { Switch } from "effect/ui/kit"

export const OnOff = <M>(
  h: Html.H<M>,
  options: {
    readonly label: string
    readonly on: boolean
    /** It has to stay as it is for now. */
    readonly isFixed?: boolean
    readonly onSet: (on: boolean) => M
  }
) =>
  Switch(h, {
    props: { checked: options.on, disabled: options.isFixed === true },
    onToggle: ({ checked }) => options.onSet(checked),
    view: (parts) =>
      h.label
        .class("onoff")
        .children(
          parts.root(h.button.class("onoff-track")).children(parts.thumb(h.span.class("onoff-thumb"))),
          options.label
        )
  })
