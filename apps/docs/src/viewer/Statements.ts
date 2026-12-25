/** The lines of code that write one node. Each value in them is linked to its row on the node. */
import { Array, Effect, Option, String } from "effect"
import { Component, Mount, type View } from "effect/ui"
import { Html, HtmlKeyboard } from "effect/ui/html"
import type { Key, Line, Statement as Lines, Token } from "../data/Doc.ts"
import { Button } from "../ui/Button.ts"
import { CodeToken, lineOf } from "../ui/Code.ts"
import { numberName } from "./Scrub.ts"
import type { Handlers } from "./Stage.ts"
import type { Found } from "./world.ts"

/** Tokens that are the same input's, with what is between them, or tokens of none. */
interface Run {
  readonly input: string | undefined
  readonly tokens: ReadonlyArray<Token>
}
const isNumber = ({ tokens }: Run): boolean =>
  Array.some(tokens, ({ input, kind }) => kind === "n" && input !== undefined)

const isBlank = ({ text }: Token): boolean => String.trim(text) === ""

const runsOf = (line: Line): ReadonlyArray<Run> =>
  Array.reduce(line, Array.empty<Run>(), (runs, token, index) => {
    const last = Array.last(runs)
    const next = line[index + 1]
    // The space between a key and its value is theirs.
    const input =
      token.input ?? (isBlank(token) && next !== undefined && next.input !== undefined ? next.input : undefined)
    return Option.match(last, {
      onNone: () => [{ input: token.input, tokens: [token] }],
      onSome: (run) =>
        run.input === input
          ? [...runs.slice(0, -1), { ...run, tokens: [...run.tokens, token] }]
          : [...runs, { input: token.input, tokens: [token] }]
    })
  })

/** Which of its lines has this input, from 0. */
const lineWith = (lines: ReadonlyArray<Line>, input: string | undefined): number =>
  input === undefined
    ? 0
    : Option.getOrElse(
        Array.findFirstIndex(lines, (line) => Array.some(line, (token) => token.input === input)),
        () => 0
      )

// Some workflows have a text of 60,000 letters in them, which is as high as eighty windows.
const mostInSight = 800
const longIn = (line: Line): Option.Option<number> =>
  Option.map(
    Array.findFirst(line, ({ kind, text }) => kind === "s" && text.length > mostInSight),
    ({ text }) => text.length
  )

/** What presses a button, on what can't be one. */
const pressed = <M>(message: M) => [
  { key: "Enter", message },
  { key: " ", message }
]

export type State = "none" | "pointed" | "chosen"

export interface CodeHandlers<M> extends Handlers<M> {
  /** Someone at a value of this node wants to be done with it. */
  readonly onStepOut: (node: string) => M
  /** A long text is to be shown whole, or not any more. */
  readonly onFold: (of: Key) => M
}

/** Stands for the node, where the others are names of its inputs. */
export const itself = "/"

/** Where a run is with a statement's node. */
export type Progress = "none" | "waiting" | "now" | "done" | "broke"

/** What went wrong is to be seen, wherever on the page someone started the run. */
const ComeIntoView = Mount.make("ComeIntoView", {}, (element: HTMLElement) =>
  Effect.sync(() => {
    const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches
    element.scrollIntoView({ block: "center", behavior: isStill ? "instant" : "smooth" })
    return Component.noop
  })
)

/** The statement of a node, to scroll to. */
export const StatementRef = Html.ref("ViewerStatement", "div")
/** What of a statement has a place in the page's order of keys, whether it is chosen or not. */
export const EndRef = Html.ref("ViewerStatementEnd", "button")

// oxlint-disable-next-line max-params -- `h.lazy` compares each argument with the last one, so an object of them would always be new
export const Statement = <M>(
  h: Html.H<M>,
  statement: Lines,
  all: ReadonlyArray<Line>,
  { node }: Pick<Found, "node">,
  state: State,
  /** The input that is chosen, and the one that is pointed at. */
  input: string | undefined,
  over: string | undefined,
  progress: Progress,
  /** The inputs that you set, with spaces between them. */
  yours: string,
  /** The inputs that there is something to say of, in the same way. */
  odd: string,
  /** The inputs whose long text is to be shown whole, in the same way. */
  unfolded: string,
  handlers: CodeHandlers<M>,
  /** Goes under the line of the input that is chosen. */
  card: View.Outlet | undefined,
  /** What the node raised, and under it what to do about that. */
  error: string | undefined,
  help: View.Outlet | undefined
) => {
  const { onFold, onLeave, onPick, onPoint, onStepOut } = handlers
  const lines = Array.take(Array.drop(all, statement.from), statement.to - statement.from + 1)
  const under = lineWith(lines, input)
  const at = over === undefined ? under : lineWith(lines, over)
  const [set, marked, whole] = [String.split(yours, " "), String.split(odd, " "), String.split(unfolded, " ")]
  const foldAt = (line: Line) =>
    Option.map(
      Option.all({
        length: longIn(line),
        key: Array.findFirst(line, ({ input: key }) => Option.fromUndefinedOr(key))
      }),
      (each) => ({ ...each, isWhole: Array.contains(whole, each.key) })
    )
  return h.div
    .ref(StatementRef.at(node.id))
    .class("statement", state !== "none" && `is-${state}`, progress !== "none" && `ran-${progress}`)
    .attrs({ "data-statement": node.id, "data-wire": node.type })
    .style({ "--line": `${at}` })
    .on("click", onPick({ node: node.id }))
    .on("pointerenter", onPoint({ node: node.id }))
    .on("pointerleave", onLeave)
    .children(
      Array.flatMap(lines, (line, index) => [
        lineOf(h, line)
          .class(index === at && "is-at", Option.exists(foldAt(line), ({ isWhole }) => !isWhole) && "is-folded")
          .children(
            Array.map(runsOf(line), (run) => {
              const { input: key, tokens } = run
              const content = Array.map(tokens, (token) => CodeToken(h, token))
              if (key === undefined) {
                return h.span.class(index === 0 && Array.contains(marked, itself) && "is-odd").children(content)
              }
              const press = HtmlKeyboard.shortcuts([
                ...pressed(onPick({ node: node.id, input: key })),
                // The keys of a value are heard here alone, and not by the viewer around it.
                { key: "Escape", message: onStepOut(node.id) }
              ])
              return h.span
                .class(
                  "value",
                  key === input && "is-it",
                  key === over && "is-over",
                  Array.contains(set, key) && "is-yours",
                  Array.contains(marked, key) && "is-odd"
                )
                .attrs({
                  "data-number": isNumber(run) ? numberName({ node: node.id, key }) : undefined,
                  // Once a statement is chosen, the keyboard goes through what is in it.
                  ...(state === "chosen" && { role: "button", tabindex: "0", "aria-pressed": `${key === input}` })
                })
                .on("click", onPick({ node: node.id, input: key }))
                .on("keydown", (event) => press(event), { preventDefault: true })
                .on("pointerenter", onPoint({ node: node.id, input: key }))
                .on("pointerleave", onPoint({ node: node.id }))
                .children(content)
            })
          ),
        "\n",
        ...Option.toArray(
          Option.map(foldAt(line), ({ isWhole, key, length }) =>
            Button(h, { look: "quiet", small: true, onPress: onFold({ node: node.id, key }) })
              .key(`fold-${key}`)
              .class("statement-fold")
              .attr("aria-expanded", `${isWhole}`)
              .children(isWhole ? "Show less of it" : `Show all ${length.toLocaleString("en")} letters`)
          )
        ),
        ...(card !== undefined && index === under
          ? // What is pressed in the card is not a press on the statement around it.
            [
              h.div
                .key("card")
                .class("statement-card")
                .on("click", () => undefined)
                .on("pointerenter", onPoint({ node: node.id, input }))
                .on("pointerleave", onPoint({ node: node.id }))
                .children(card)
            ]
          : [])
      ]),
      error !== undefined &&
        h.div
          .key("error")
          .class("statement-error")
          .attr("role", "alert")
          .onMount(ComeIntoView())
          .on("click", () => undefined)
          .children(h.p(error), help),
      h.button
        .ref(EndRef.at(node.id))
        .class("statement-end")
        .attrs({
          type: "button",
          "aria-label": `Show ${node.title} in the graph`,
          "aria-pressed": `${state === "chosen"}`
        })
        .on("click", onPick({ node: node.id }))
    )
}
