/** A button with room for an icon only. Its name is read aloud, and shown beside the pointer. */
import type { Html } from "effect/ui/html"
import * as Kit from "effect/ui/kit"
import { Icon, type IconName } from "./Icon.ts"

export interface IconButtonLooks {
  readonly icon: IconName
  /** What a press does, such as `Copy the code`. */
  readonly name: string
  readonly small?: boolean | undefined
}

/** Makes a button of any part of the kit that takes an element, such as a dialog's `close`. */
export const iconButton = <M>(h: Html.H<M>, { name, small = false }: Omit<IconButtonLooks, "icon">) =>
  h.button.class("icon-button", small && "icon-button-small").attrs({ "aria-label": name, "data-tip": name })

export const IconButton = <M>(
  h: Html.H<M>,
  options: IconButtonLooks & {
    readonly disabled?: boolean | undefined
    /** Presses do nothing for now. It keeps the focus. */
    readonly busy?: boolean | undefined
    readonly onPress: M
  }
) =>
  Kit.Button(h, {
    element: iconButton(h, options),
    props: {
      disabled: options.disabled === true || options.busy === true,
      focusableWhenDisabled: options.busy === true
    },
    onPress: options.onPress
  }).children(Icon(h, options.icon))
