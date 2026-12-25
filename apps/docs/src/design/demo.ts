/**
 * What a component of the kit shows of itself: the code that makes it, whose
 * values can be changed in place, the component as that code makes it, and its
 * states. Each has its own beside it, in `src/ui/NAME.demo.ts`.
 */
import { Array, Option, Predicate, Schema, type Scope, String } from "effect"
import { UiSchema, type View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Box, Value } from "../data/Doc.ts"
import type { Mark } from "../engine/tokens.ts"
import { type Knob, read, type Settings, writtenAs } from "./knobs.ts"

export const DemoMessage = UiSchema.TaggedEnum({
  /** A knob was turned, in the code or by the component itself, which then says what it sent. */
  Turned: { name: Schema.String, value: Value, sent: Schema.optionalKey(Schema.String) },
  Sent: { words: Schema.String },
  Measured: { box: Box },
  ClickedReset: {}
})
export type DemoMessage = typeof DemoMessage.Type

/** What a demo's component is drawn from. */
export interface Live {
  /** Tells it from the other components in the same place. */
  readonly key: string
  readonly get: <A extends Value>(knob: Knob<A>) => A
  /** The component itself asks for a value of a knob, by the message with this name. */
  readonly take: (knob: Knob, message: string) => (value: Value) => DemoMessage
  /** The component sent a message that changes nothing here. */
  readonly say: (words: string) => DemoMessage
}

/** A picture of the component in one of its states. */
export interface State {
  readonly name: string
  readonly settings?: Settings
  /** What only a pointer or the keyboard brings about. */
  readonly under?: "hover" | "focus" | "active"
  /** The part of the component that this happens to. The first one without it. */
  readonly at?: string
  readonly isOnCanvas?: boolean
}

export interface Source {
  readonly parts: ReadonlyArray<string | Knob>
}

/** The code that makes a component, with its knobs where their values go. */
export const code = (strings: TemplateStringsArray, ...knobs: ReadonlyArray<Knob>): Source => ({
  parts: Array.flatMap(strings, (text, index) => [text, ...Option.toArray(Array.get(knobs, index))])
})

/** An option can be called what TypeScript has a word for, such as `type`. */
const optionsIn = (text: string, from: number): ReadonlyArray<Mark> =>
  Array.map(Array.fromIterable(String.matchAll(text, /\b\w+(?=: )/g)), ({ 0: name, index = 0 }) => ({
    start: from + index,
    end: from + index + name.length,
    token: { input: "" }
  }))

/** The code as it is with these settings, and where in it each knob's value is. */
export const written = (
  { parts }: Source,
  settings: Settings
): { readonly source: string; readonly marks: ReadonlyArray<Mark> } =>
  Array.reduce(parts, { source: "", marks: Array.empty<Mark>() }, ({ marks, source }, part) => {
    if (Predicate.isString(part)) {
      return { source: source + part, marks: [...marks, ...optionsIn(part, source.length)] }
    }
    const text = writtenAs(part, read(settings, part))
    return {
      source: source + text,
      marks: [...marks, { start: source.length, end: source.length + text.length, token: { input: part.name } }]
    }
  })

export interface Demo {
  /** Its name in code. */
  readonly name: string
  /** What it is for, and when something else is the better choice. */
  readonly says: string
  readonly code: Source
  readonly view: (h: Html.H<DemoMessage>, live: Live) => View.Content<DemoMessage, Scope.Scope>
  readonly states?: ReadonlyArray<State>
  /** How wide a picture of a state has to be, in rem, where that isn't what most need. */
  readonly room?: number
  /** Each of its options, and what it does. */
  readonly props: Readonly<Record<string, string>>
  readonly keys?: ReadonlyArray<readonly [keys: ReadonlyArray<string>, does: string]>
  /** It is as wide as its place, and not as what is in it. */
  readonly isWide?: boolean
  readonly isOnCanvas?: boolean
}

/** Words for every option that a component takes. The compiler asks for each of them, and for no other. */
export type PropWords<Options> = { readonly [Name in keyof Options]-?: string }

/** A demo of what takes these options, such as `demo<Component.Props<typeof Choice>>({ … })`. */
export const demo = <Options>(options: Omit<Demo, "props"> & { readonly props: PropWords<Options> }): Demo => options

/** Its place on the page. */
export const idOf = ({ name }: Pick<Demo, "name">): string => String.toLowerCase(name)
