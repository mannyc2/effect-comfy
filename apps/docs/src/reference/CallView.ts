/** One call as a program, a terminal and an agent make it, and what came back. */
import { Array, Option, Schema } from "effect"
import type { Html } from "effect/ui/html"
import { Sample } from "../ui/Sample.ts"
import { Segments } from "../ui/Segments.ts"
import type { Call } from "./Data.ts"

/** Who calls. The choice is the page's, for every call on it. */
export const Caller = Schema.Literals(["TypeScript", "Terminal", "Agent"])
export type Caller = typeof Caller.Type

export const CallView = <M>(
  h: Html.H<M>,
  options: {
    readonly name: string
    readonly call: Call
    readonly caller: Caller
    readonly streams: boolean
    readonly onCaller: (caller: string) => M
  }
) => {
  const { call, caller, name, onCaller, streams } = options
  const { answer, code, command, printed, tool } = call
  const program = { by: Caller.make("TypeScript"), made: code }
  const ways = [
    program,
    ...(command === undefined ? [] : [{ by: Caller.make("Terminal"), made: command }]),
    ...(tool === undefined ? [] : [{ by: Caller.make("Agent"), made: tool }])
  ]
  // One that can't be made this way shows how a program does it.
  const { by: shown, made } = Option.getOrElse(
    Array.findFirst(ways, ({ by }) => by === caller),
    () => program
  )
  return h.section.class("call").children(
    h.div.class("call-head").children(
      h.h4("One call"),
      ways.length > 1 &&
        Segments(h, {
          name: `Who calls ${name}`,
          value: shown,
          items: Array.map(ways, ({ by }) => ({ value: by, label: by })),
          onPick: onCaller
        })
    ),
    Sample(h, { key: `call-${name}-${shown}`, props: { code: made } }),
    shown === "Terminal" && printed !== undefined
      ? h.div
          .key("printed")
          .class("call-result")
          .children(h.h4("What it prints"), Sample(h, { key: `printed-${name}`, props: { code: printed } }))
      : answer !== undefined &&
          h.div
            .key("answer")
            .class("call-result")
            .children(
              h.h4(streams ? "What it streams" : "What it gives"),
              Sample(h, { key: `answer-${name}`, props: { code: answer } })
            )
  )
}
