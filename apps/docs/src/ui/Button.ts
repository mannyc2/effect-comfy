/** Something to press: `solid` for the one thing a view is for, `outline` and `quiet` for the rest, `word` within text. */
import type { Html } from "effect/ui/html"
import * as Kit from "effect/ui/kit"
import { Wire } from "./Busy.ts"
import { Icon, type IconName } from "./Icon.ts"

export type ButtonLook = "solid" | "outline" | "quiet" | "word"

export interface ButtonLooks {
  readonly look?: ButtonLook | undefined
  readonly small?: boolean | undefined
  /** Goes before the words, and says the same. */
  readonly icon?: IconName | undefined
}

/** The classes of a button, for the parts of the kit that take an element, such as a dialog's trigger. */
export const buttonClass = ({ icon, look = "solid", small = false }: ButtonLooks = {}): string =>
  `button button-${look}${small ? " button-small" : ""}${icon === undefined ? "" : " button-with-icon"}`

/**
 * A button that does something here. While it is `busy` it keeps its words, its
 * width and the focus, and presses do nothing. Say beside it, in a `Busy`, what goes on.
 */
export const Button = <M>(
  h: Html.H<M>,
  options: ButtonLooks & {
    readonly busy?: boolean | undefined
    readonly disabled?: boolean | undefined
    readonly onPress: M
  }
) => {
  const { busy, disabled, icon, onPress } = options
  const element = h.button.class(buttonClass(options)).attr("data-busy", busy === true ? "" : undefined)
  // Left out, `disabled` stays for the caller to set on the element.
  const button =
    busy === undefined && disabled === undefined
      ? element.attr("type", "button").on("click", onPress)
      : Kit.Button(h, {
          element,
          props: { disabled: busy === true || disabled === true, focusableWhenDisabled: busy === true },
          onPress
        })
  return button.children(busy === true && Wire(h), icon !== undefined && Icon(h, icon))
}

/** A link that looks like a button, for what is on another page. */
export const ButtonLink = <M>(h: Html.H<M>, options: ButtonLooks & { readonly href: string }) =>
  h.a
    .class(buttonClass(options))
    .attr("href", options.href)
    .children(options.icon !== undefined && Icon(h, options.icon))
