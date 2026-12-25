/**
 * A workflow as an agent has it: one tool, with the inputs you let it set. What
 * you switch on has a wire into the workflow, and the agent's next call makes
 * use of it. Until someone asks, it shows the call that the build recorded.
 */
import { Array, Option, Record, Schema, Predicate } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Code, type Line, type Token } from "../../data/Doc.ts"
import { Moving } from "../../diagram/Moving.ts"
import { FigureView, Views } from "../../home/Views.ts"
import { Button } from "../../ui/Button.ts"
import { CodeToken, lineOf } from "../../ui/Code.ts"
import { OnOff } from "../../ui/OnOff.ts"
import { Sample } from "../../ui/Sample.ts"
import { Ways } from "../../ui/Ways.ts"
import { feeds, rows, sceneOf } from "./draw.ts"
import { Drawn } from "./Drawn.ts"
import { RunAgent } from "./RunAgent.ts"
import { Seen } from "./Seen.ts"
import { isOver, type Story, storyOf } from "./story.ts"
import { Param, params, usual, type Values, WishId, wishes, wishOf } from "./wishes.ts"

const Message = UiSchema.TaggedEnum({
  PickedView: { view: FigureView },
  Set: { param: Param, isOn: Schema.Boolean },
  Asked: { wish: Schema.String },
  ClickedAgain: {},
  Saw: { seen: Seen }
})
const isWish = Schema.is(WishId)

const forms = ["wide", "narrow"] as const

/** The code without the lines of what an agent may not set. The site itself uses it, and that is all it exports it for. */
const codeWith = ({ lines }: Code, picked: ReadonlyArray<Param>): Code => {
  const isOff = (line: Line): boolean =>
    Array.some(
      params,
      (param) => line[1]?.text === param && line[3]?.text !== undefined && !Array.contains(picked, param)
    )
  const kept = Array.map(
    Array.filter(lines, (line) => !isOff(line)),
    (line) => (line[0]?.text === "export" ? Array.drop(line, 2) : line)
  )
  return {
    lines: kept,
    source: Array.join(
      Array.map(kept, (line) =>
        Array.join(
          Array.map(line, ({ text }) => text),
          ""
        )
      ),
      "\n"
    )
  }
}

const mark = (text: string): Token => ({ text, kind: "p" })
/** The call as code. */
const callOf = (tool: string, sent: Values): ReadonlyArray<Line> => {
  const values = Record.toEntries(sent)
  return values.length === 0
    ? [[{ text: tool }, mark("({})")]]
    : [
        [{ text: tool }, mark("({")],
        ...Array.map(values, ([name, value], index): Line => [
          { text: "  " },
          { text: name },
          mark(": "),
          Predicate.isString(value) ? { text: `"${value}"`, kind: "s" } : { text: `${value}`, kind: "n" },
          ...(index < values.length - 1 ? [mark(",")] : [])
        ]),
        [mark("})")]
      ]
}

const statusOf = ({ failure, picture, sent, steps }: Story): string =>
  Option.isSome(failure)
    ? "It got no picture"
    : Option.match(steps, {
        onNone: () => (Option.isSome(sent) ? "ComfyUI loads the model" : "The agent reads what the tool takes"),
        onSome: ({ of, step }) => (Option.isSome(picture) ? `Done in ${of} steps` : `Step ${step} of ${of}`)
      })

export const AgentNoDeps = Html.component({
  name: "Agent",
  props: Schema.Struct({ drawn: Drawn, code: Code }),
  model: Schema.Struct({
    view: FigureView,
    wish: WishId,
    picked: Schema.Array(Param),
    seen: Schema.Array(Seen)
  }),
  message: Message
}).make({
  init: ({ props }) => ({ view: "demo" as const, ...usual, seen: props.drawn.seen }),
  update: ($, message) => {
    const ask = (next: { readonly wish: WishId; readonly picked: ReadonlyArray<Param> }) =>
      $.evolve({ ...next, seen: [] }).run(
        RunAgent.make(next).pipe(
          Command.match({
            onSuccess: (seen) => Message.Saw({ seen }),
            onFailure: ({ message: text }) => Message.Saw({ seen: Seen.cases.Failed.make({ text }) })
          })
        )
      )
    return Message.match(message, {
      PickedView: ({ view }) => $.evolve({ view }),
      Set: ({ isOn, param }) =>
        ask({
          wish: $.model.wish,
          picked: Array.filter(params, (each) => (each === param ? isOn : Array.contains($.model.picked, each)))
        }),
      Asked: ({ wish }) => (isWish(wish) ? ask({ wish, picked: $.model.picked }) : $.model),
      ClickedAgain: () => ask({ wish: $.model.wish, picked: $.model.picked }),
      Saw: ({ seen }) => $.evolve({ seen: [...$.model.seen, seen] })
    })
  },
  view: (h, { picked, seen, view, wish: asked }) => {
    const { code, drawn } = h.props
    const story = storyOf(seen)
    const wish = wishOf(asked)
    const isDone = isOver(story)
    const sent = Option.getOrElse(story.sent, (): Values => ({}))
    const share = Option.match(story.steps, { onNone: () => 0, onSome: ({ of, step }) => step / of })
    const shape = {
      width: Predicate.isNumber(sent["width"]) ? sent["width"] : 1024,
      height: Predicate.isNumber(sent["height"]) ? sent["height"] : 1024
    }

    const Board = (name: (typeof forms)[number]) => {
      const form = drawn[name]
      return h.div
        .class("agent-board", `is-${name}`)
        .key(name)
        .style({ "--w": `${form.width}`, "--h": `${form.height}` })
        .children(
          Moving(h, {
            key: name,
            props: {
              scene: sceneOf(form, picked, story),
              version: `${Array.join(picked, ",")} ${Option.getOrElse(story.node, () => "")} ${share}`,
              between: feeds,
              label: `A workflow of seven nodes. The tool sets ${Array.join(picked, ", ")} in it.`,
              scheme: "dark"
            }
          }),
          h.div
            .class("agent-tool")
            .style({
              "--x": `${form.card.x}`,
              "--y": `${form.card.y}`,
              "--width": `${form.card.width}`,
              "--top": `${rows.top}`,
              "--row": `${rows.height}`
            })
            .children(
              h.p.class("agent-tool-name").children("paint"),
              Array.map(params, (param) => {
                const isOn = Array.contains(picked, param)
                return h.div
                  .class("agent-tool-row", isOn && "is-on")
                  .key(param)
                  .children(
                    OnOff(h, {
                      label: param,
                      on: isOn,
                      // A tool that takes nothing by name would take every input there is.
                      isFixed: isOn && picked.length === 1,
                      onSet: (on) => Message.Set({ param, isOn: on })
                    })
                  )
              })
            )
        )
    }

    return h.div.class("agent").children(
      h.div.class("agent-canvas canvas-scope").children(Array.map(forms, (name) => Board(name))),
      h.div.class("agent-side").children(
        Views(h, { value: view, onPick: (each) => Message.PickedView({ view: each }) }),
        view === "code"
          ? h.div
              .key("code")
              .class("agent-code")
              .children(Sample(h, { key: "code", props: { code: codeWith(code, picked) } }))
          : h.div
              .key("asks")
              .class("agent-asks")
              .children(
                Ways(h, {
                  key: "wish",
                  asks: "Ask the agent",
                  value: asked,
                  items: Array.map(wishes, ({ asks, id }) => ({ value: id, label: asks })),
                  onPick: (picks) => Message.Asked({ wish: picks })
                }),
                Button(h, { look: "outline", small: true, onPress: Message.ClickedAgain() }).children("Ask again")
              )
      ),
      h.div.class("agent-talk").children(
        h.div.class("agent-call").children(
          h.p.class("ways-asks").children("The agent calls your tool"),
          h.pre
            .class("code")
            .children(
              h.code.children(
                Array.map(Option.isSome(story.sent) ? callOf("paint", sent) : [], (line) =>
                  lineOf(h, line).children(Array.map(line, (token) => CodeToken(h, token)))
                )
              )
            ),
          h.div
            .class("agent-progress")
            .style({ "--done": `${isDone ? 1 : share}` })
            .children(h.span.class("agent-bar").attr("aria-hidden", "true"), h.p(statusOf(story)))
        ),
        h.div.class("agent-answer").children(
          h.p.class("ways-asks").children("The agent answers"),
          h.p
            .attr("role", "status")
            .children(
              Option.isSome(story.picture)
                ? wish.says(sent)
                : Option.getOrElse(story.failure, () => "It waits for the picture.")
            ),
          h.div
            .class("agent-picture")
            .style({ "--shape": `${shape.width} / ${shape.height}` })
            .children(
              Option.match(story.picture, {
                onNone: () => null,
                onSome: ({ height, href, width }) =>
                  h.img.attrs({
                    src: href,
                    width: `${width}`,
                    height: `${height}`,
                    alt: `${sent["prompt"] ?? "A lighthouse"}`
                  })
              })
            )
        )
      ),
      h.p.class("honest").children("Agent lines are scripted. The tool call is real, on a fake ComfyUI.")
    )
  }
})

export const Agent = AgentNoDeps.pipe(Component.provide(RunAgent.layer))
