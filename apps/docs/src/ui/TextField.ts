/** A line to type, under the words that ask for it. What is wrong with it is said under it. */
import type { Html } from "effect/ui/html"
import { Field, Input } from "effect/ui/kit"
import { onKey } from "./typing.ts"

export const TextField = <M>(
  h: Html.H<M>,
  options: {
    /** Tells it from others in the same view. */
    readonly key: string
    /** What it asks for. */
    readonly label: string
    readonly value: string
    /** What helps to answer it. */
    readonly note?: string | undefined
    /** What is wrong with what it holds, and what to do about that. */
    readonly problem?: string | undefined
    /** An answer as an example. */
    readonly placeholder?: string | undefined
    readonly type?: "text" | "url" | "password" | undefined
    /** It holds something for a program, such as an address. */
    readonly isCode?: boolean | undefined
    readonly disabled?: boolean | undefined
    /** It has the focus when the sheet it is on opens, and not the cross. */
    readonly autofocus?: boolean | undefined
    readonly onType: (text: string) => M
    /** For the Enter key. */
    readonly onEnter?: M | undefined
  }
) => {
  const {
    autofocus = false,
    disabled = false,
    isCode = false,
    key,
    label,
    note,
    onEnter,
    onType,
    placeholder,
    problem,
    type,
    value
  } = options
  return Field(h, {
    key,
    props: {
      disabled,
      filled: value !== "",
      described: note !== undefined,
      ...(problem !== undefined && { invalid: true })
    },
    view: (field) => {
      const input = Input(h, {
        element: field.control(h.input.class("textfield-input field-box", isCode && "is-code")),
        props: { value },
        onUpdate: ({ value: text }) => onType(text)
      }).attrs({
        type: type ?? "text",
        placeholder,
        spellcheck: "false",
        autocomplete: "off",
        autofocus: autofocus ? "" : undefined
      })
      return field
        .root(h.div.class("textfield"))
        .children(
          field.label(h.label.class("textfield-label")).children(label),
          onEnter === undefined ? input : input.on("keydown", onKey("Enter", onEnter), { preventDefault: true }),
          field.error(h.p.class("textfield-problem"))?.children(problem),
          note !== undefined && field.description(h.p.class("textfield-note")).children(note)
        )
    }
  })
}
