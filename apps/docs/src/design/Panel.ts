/** Code whose values are controls: what is changed in it changes beside it. */
import { Array, Option, Predicate, Record } from "effect"
import type { Html } from "effect/ui/html"
import { NumberField } from "effect/ui/kit"
import type { Token, Value } from "../data/Doc.ts"
import { linesOf } from "../engine/tokens.ts"
import { Choice } from "../ui/Choice.ts"
import { CodeToken, lineOf } from "../ui/Code.ts"
import { CopyButton } from "../ui/CopyButton.ts"
import { DemoMessage, type Source, written } from "./demo.ts"
import { Kind, type Knob, read, type Settings, writtenAs } from "./knobs.ts"

const Control = (h: Html.H<DemoMessage>, knob: Knob, settings: Settings) => {
  const { kind, name } = knob
  const value = read(settings, knob)
  const turned = (next: Value) => DemoMessage.Turned({ name, value: next })
  return Kind.match(kind, {
    OneOf: ({ options }) =>
      Choice(h, {
        key: `knob-${name}`,
        props: {
          name,
          look: "code",
          value: `${value}`,
          shown: writtenAs(knob, value),
          options: Array.map(options, (option) => ({ value: option, label: option }))
        },
        onEmit: { Picked: ({ value: next }) => turned(next) }
      }),
    YesNo: () =>
      h.button
        .class("knob k")
        .attrs({ type: "button", "aria-label": name, "aria-pressed": `${value === true}` })
        .on("click", turned(value !== true))
        .children(`${value}`),
    Words: () =>
      h.label.class("knob knob-field s").children(
        '"',
        h.input
          .attrs({ "aria-label": name, spellcheck: "false", autocomplete: "off" })
          .value(`${value}`)
          .on("input", ({ value: next }) => turned(next)),
        '"'
      ),
    Amount: ({ max, min, step = 1 }) =>
      NumberField(h, {
        key: `knob-${name}`,
        props: {
          value: Number(value),
          min,
          max,
          step,
          smallStep: step,
          largeStep: step * 10,
          locale: "en-US",
          format: { useGrouping: false, maximumFractionDigits: 6 }
        },
        onEmit: {
          Updated: ({ value: next }) => (next === null ? undefined : turned(next)),
          Committed: () => undefined
        },
        view: (field) =>
          field
            .root(h.span.class("knob knob-field n"))
            .children(
              field.group(h.span.attr("aria-label", name)).children(field.input(h.input.attr("aria-label", name)))
            )
      })
  })
}

export const Panel = (h: Html.H<DemoMessage>, source: Source, settings: Settings) => {
  const { marks, source: text } = written(source, settings)
  const knobs = Record.fromIterableWith(
    Array.filter(source.parts, (part): part is Knob => !Predicate.isString(part)),
    (knob) => [knob.name, knob]
  )
  const Part = (token: Token) =>
    Option.match(
      Option.flatMap(Option.fromUndefinedOr(token.input), (name) => Record.get(knobs, name)),
      { onNone: () => CodeToken(h, token), onSome: (knob) => Control(h, knob, settings) }
    )
  return h.div
    .class("specimen-code")
    .children(
      h.pre
        .class("code")
        .children(
          h.code.children(
            Array.flatMap(linesOf(text, marks), (line) => [
              lineOf(h, line).children(Array.map(line, (token) => Part(token))),
              "\n"
            ])
          )
        ),
      CopyButton(h, { key: "copy", props: { text, name: "Copy the code", look: "corner" } })
    )
}
