/** A line of a program, and with it what it printed and which files it wrote. */
import { Array, Option, Predicate, String } from "effect"
import { Html, HtmlKeyboard } from "effect/ui/html"
import type { Line } from "../data/Doc.ts"
import { CodeToken, lineOf } from "../ui/Code.ts"
import type { Setting } from "./Output.ts"
import { written } from "./forPage.ts"
import { flat, placed, type Printed, type Saved, saidOf } from "./rows.ts"

/** What a line does in a run. */
export interface Done {
  readonly printed: ReadonlyArray<Printed>
  readonly saved: ReadonlyArray<Saved>
}

/** Along the time of the run, beside the line. The words by the last mark say what that was. */
const Track = <M>(h: Html.H<M>, printed: ReadonlyArray<Printed>, all: number) => {
  const place = (ms: number): string => `${Math.min(1, ms / all)}`
  return h.span
    .class("track")
    .attr("aria-hidden", "true")
    .children(
      Array.map(printed, (each, index) =>
        h.span
          .key(`${index}`)
          .class("track-mark", index === printed.length - 1 && "is-last")
          .style({ "--at": place(each.at) })
      ),
      Array.map(Array.takeRight(printed, 1), (each) =>
        h.span
          .key("words")
          .class("track-words", each.at / all > 0.6 && "is-before", each.isError && "is-error")
          .style({ "--at": place(each.at) })
          .children(flat(each.text))
      )
    )
}

export const Picture = <M>(h: Html.H<M>, { href, path }: Saved) =>
  h.span
    .key(path)
    .class("program-picture")
    .children(h.img.attrs({ src: href, alt: "", width: "160", height: "160" }), h.span(path))

const places = [1, 2, 3]
/** More lines than this get a place of their own to scroll in. */
const long = 14
const hasPicture = ({ href }: Saved): boolean => href !== undefined

/** Under the line, where there is no room beside it. What an earlier run did there keeps its room. */
const Under = <M>(h: Html.H<M>, { printed, saved }: Done, before: Done) => {
  const { all, room, times } = saidOf(printed, before.printed)
  return h.span
    .class("said")
    .attr("aria-hidden", "true")
    .children(
      Array.map(all, ({ isError, text }, index) =>
        h.span
          .key(`${index}`)
          .class(
            "said-line",
            isError && "is-error",
            times !== undefined && "is-many",
            times === undefined && String.split(text, "\n").length > long && "is-long"
          )
          .children(
            h.span(times === undefined ? text : flat(text)),
            times !== undefined && h.span.class("said-times").children(`last of ${times}`)
          )
      ),
      Array.map(Array.take(places, room), (index) => h.span.key(`room-${index}`).class("said-line said-room")),
      Array.map(saved, (each) =>
        hasPicture(each) ? Picture(h, each) : h.span.key(each.path).class("said-line").children(`wrote ${each.path}`)
      ),
      Array.map(Array.drop(before.saved, saved.length), (each) =>
        h.span.key(`room-${each.path}`).class(hasPicture(each) ? "program-picture picture-room" : "said-line said-room")
      )
    )
}

/** The field for another value, and the value in the code. */
export const FieldRef = Html.ref("ProgramField", "input")
export const ValueRef = Html.ref("ProgramValue", "span")

/** A value in the code that a reader can put another in the place of. */
export interface Value<M> {
  readonly key: string
  readonly setting: Setting
  readonly now: Setting["value"]
  /** Whether someone is typing another. */
  readonly isOpen: boolean
  readonly onOpen: M
  readonly onType: (value: Setting["value"]) => M
  readonly onRun: M
  readonly onClose: M
  /** It gets the value back that it had when they came. */
  readonly onCancel: M
}

const read = (text: string, before: Setting["value"]): Option.Option<Setting["value"]> =>
  Predicate.isString(before)
    ? Option.some(text)
    : Option.filter(Option.some(globalThis.Number(text)), (number) => text !== "" && globalThis.Number.isFinite(number))

const ValueText = <M>(h: Html.H<M>, value: Value<M>) => {
  const { isOpen, key, now, onCancel, onClose, onOpen, onRun, onType, setting } = value
  const kind = Predicate.isNumber(setting.value) ? "n" : "s"
  const typing = HtmlKeyboard.shortcuts([
    { key: "Enter", message: onRun, whileTyping: true },
    { key: "Escape", message: onCancel, whileTyping: true }
  ])
  const opening = HtmlKeyboard.shortcuts([
    { key: "Enter", message: onOpen },
    { key: " ", message: onOpen }
  ])
  return isOpen
    ? h.input
        .key(`${key}-open`)
        .ref(FieldRef.at(key))
        .class("setting-input", kind)
        .attrs({
          type: "text",
          inputmode: kind === "n" ? "decimal" : undefined,
          "aria-label": "Its new value",
          spellcheck: "false",
          autocomplete: "off"
        })
        .value(`${now}`)
        .on("input", (typed) =>
          Option.getOrUndefined(Option.map(read(typed.value, setting.value), (each) => onType(each)))
        )
        .on("blur", onClose)
        .on("keydown", (event) => typing(event))
    : h.span
        .key(key)
        .ref(ValueRef.at(key))
        .class("setting", kind, now !== setting.value && "is-yours")
        .attrs({ role: "button", tabindex: "0", "aria-label": `Change ${now}` })
        .on("click", onOpen)
        .on("keydown", (event) => opening(event), { preventDefault: true })
        .children(written(now))
}

export const Row = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string
    readonly index: number
    readonly line: Line
    readonly is: {
      readonly lit: boolean
      readonly meant: boolean
      readonly now: boolean
      /** It is about the node that someone looks at. */
      readonly linked: boolean
    }
    /** Of a line that is about a node, the type of what the node makes, and what happens when someone points at it. */
    readonly wire: string | undefined
    readonly onPoint: M | undefined
    readonly onLeave: M
    readonly done: Done
    readonly before: Done
    /** How long the run is. */
    readonly all: number
    readonly valueAt: (column: number) => Option.Option<Value<M>>
  }
) => {
  const { all, before, done, index, is, key, line, onLeave, onPoint, valueAt, wire } = options
  const isSilent = Array.every([done.printed, done.saved, before.printed, before.saved], (each) => each.length === 0)
  return h.span
    .key(key)
    .class("program-row", is.lit && "is-lit", is.meant && "is-meant", is.now && "is-now", is.linked && "is-linked")
    .attrs({ "data-row": `${index}`, "data-wire": wire })
    .on("pointerenter", () => onPoint)
    .on("pointerleave", () => (onPoint === undefined ? undefined : onLeave))
    .children(
      lineOf(h, line).children(
        Array.map(placed(line), ({ column, token }) =>
          Option.match(valueAt(column), { onNone: () => CodeToken(h, token), onSome: (value) => ValueText(h, value) })
        ),
        "\n"
      ),
      Track(h, done.printed, all),
      !isSilent && Under(h, done, before)
    )
}
