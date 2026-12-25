/**
 * Two links that anyone can plug in wrong, on the nodes as in the code. The
 * compiler's answer is under the line it is about, and next to it is the JSON
 * that ComfyUI would get, which looks no worse for it.
 */
import { Array, Option, Schema, String } from "effect"
import { Scene, Transition } from "effect-diagram"
import { Component, Mount, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import type { Code, Line, Token } from "../../data/Doc.ts"
import { type Between, Moving } from "../../diagram/Moving.ts"
import { Button } from "../../ui/Button.ts"
import { Choice } from "../../ui/Choice.ts"
import { CodeToken, lineOf } from "../../ui/Code.ts"
import { Aim, bend, Dragged, DragWires } from "./drag.ts"
import { type Board, Links, right, Source, Target, type Way, Wiring } from "./Wiring.ts"

const Message = UiSchema.TaggedEnum({
  Dragged: { dragged: Dragged },
  Picked: { target: Target, source: Schema.String },
  ClickedRepair: {}
})
const isSource = Schema.is(Source)
const CodeRef = Html.ref("LinkCode", "pre")

const targets = Target.literals
const sources = Source.literals
const forms = ["wide", "narrow"] as const

const isWrong = (links: Links): boolean => links.samples !== right.samples || links.vae !== right.vae

/** The links as they would be, were the wire let go here. */
const linksWith = (links: Links, aim: Aim | undefined): Links =>
  aim?.target === undefined ? links : { ...links, [aim.target]: aim.source }

/** The nodes with their wires under them, but for one that is held, and red around the node that gets a wrong one. */
const wired = (
  { node, scene, sources: outputs, targets: inputs }: Board,
  links: Links,
  held: Target | undefined
): Scene.Scene => {
  const wires = Array.map(
    Array.filter(targets, (target) => target !== held),
    (target): Scene.Mark => {
      const from = outputs[links[target]]
      const to = inputs[target]
      const [out, into] = bend(from, to)
      return {
        _tag: "Path",
        id: `wire-${target}`,
        part: `wire-${target}`,
        role: "edge",
        outline: Scene.cubicOutline([
          { points: [from.x, from.y, out.x, out.y, into.x, into.y, to.x, to.y], closed: false }
        ]),
        paint: { fill: "none", stroke: from.color, strokeWidth: 3 }
      }
    }
  )
  const outline: Scene.Mark = {
    _tag: "Rect",
    id: "wrong",
    part: "wrong",
    role: "group",
    x: node.x - 5,
    y: node.y - 5,
    width: node.width + 10,
    height: node.height + 10,
    radius: 14,
    paint: { fill: "none", stroke: "#ff9d94", strokeWidth: 2.5 }
  }
  return Scene.modify(scene, ({ marks }) => ({ marks: [...wires, ...marks, ...(isWrong(links) ? [outline] : [])] }))
}

const glides: Between = (from, to) => Transition.between(from, to, { duration: 240 })
/** What is held is there already. */
const atOnce: Between = () => undefined

/** Where a point of the board is on the page, which shows it at any size. */
const placeOf = (
  { scene: { height, width } }: Board,
  { x, y }: { readonly x: number; readonly y: number }
): Readonly<Record<string, string>> => ({
  left: `${((x / width) * 100).toFixed(3)}%`,
  top: `${((y / height) * 100).toFixed(3)}%`
})

/** `  vae: clip,`: the indent, the input's name, what is between, the output's name, and the comma. */
const nameAt = 1
const valueAt = 4
const inputOf = (line: Line, index: number, lines: ReadonlyArray<Line>): Target | undefined =>
  // The input's own line is after the last call opens. An output's name can be the same.
  index < lines.length - 3
    ? undefined
    : Array.findFirst(targets, (target) => Option.getOrUndefined(Array.get(line, nameAt))?.text === target).pipe(
        Option.getOrUndefined
      )

const mark = (text: string): Token => ({ text, kind: "p" })
const string = (text: string): Token => ({ text: `"${text}"`, kind: "s" })
const named = (name: string): ReadonlyArray<Token> => [{ text: `"${name}"` }, mark(":"), { text: " " }]

/** The node that the links go to, as ComfyUI is sent it. */
const jsonOf = ({ json }: Way): ReadonlyArray<Line> => {
  const link = (target: Target): ReadonlyArray<Token> => {
    const [node, output = ""] = String.split(String.slice(json[target], 1, -1), ", ")
    return [mark("["), { text: node, kind: "s" }, mark(", "), { text: output, kind: "n" }, mark("]")]
  }
  return [
    [...named("3"), mark("{")],
    [{ text: "  " }, ...named("class_type"), string("VAEDecode"), mark(",")],
    [{ text: "  " }, ...named("inputs"), mark("{")],
    [{ text: "    " }, ...named("samples"), ...link("samples"), mark(",")],
    [{ text: "    " }, ...named("vae"), ...link("vae")],
    [mark("  }")],
    [mark("}")]
  ]
}

export const LinkBoard = Html.component({
  name: "LinkBoard",
  props: Wiring,
  model: Schema.Struct({ links: Links, aim: Schema.optional(Aim) }),
  message: Message
}).make({
  init: () => ({ links: { samples: "latent", vae: "clip" } }),
  update: {
    Dragged: ($, { dragged }) =>
      Dragged.match(dragged, {
        Aimed: ({ aim }) => $.evolve({ aim }),
        Dropped: () => $.evolve({ links: linksWith($.model.links, $.model.aim), aim: undefined }),
        Cancelled: () => $.evolve({ aim: undefined })
      }),
    Picked: ($, { source, target }) =>
      isSource(source) ? $.evolve({ links: { ...$.model.links, [target]: source } }) : $.model,
    // The button is gone, and with it the focus.
    ClickedRepair: ($) =>
      $.evolve({ links: right }).run(HtmlCommand.focus(CodeRef, () => Component.noop, { preventScroll: true }))
  },
  view: (h, { aim, links: kept }) => {
    const { boards, ways } = h.props
    const links = linksWith(kept, aim)
    const typeOf = (source: Source): string => boards.wide.sources[source].type
    const outputs = Array.map(sources, (source) => ({ value: source, label: source, note: typeOf(source) }))

    const Nodes = (form: (typeof forms)[number]) => {
      const board = boards[form]
      return h.div
        .class("links-board", `is-${form}`)
        .key(form)
        .style({ "--shape": `${board.scene.width} / ${board.scene.height}` })
        .onMount(Mount.map(DragWires(), (dragged) => Message.Dragged({ dragged })))
        .children(
          Moving(h, {
            key: form,
            props: {
              scene: wired(board, links, aim?.target === undefined ? aim?.from : undefined),
              version: `${links.samples} ${links.vae} ${aim?.target === undefined ? (aim?.from ?? "") : ""}`,
              between: aim === undefined ? glides : atOnce,
              label: "Load Checkpoint and Empty Latent Image, linked to VAE Decode",
              scheme: "dark"
            }
          }),
          h.svg.class("links-loose").attr("aria-hidden", "true").children(h.path.attr("data-loose", "")),
          Array.map(sources, (source) =>
            h.span
              .class("links-socket")
              .key(`from-${source}`)
              .attrs({ "aria-hidden": "true", "data-source": source, "data-wire": typeOf(source) })
              .style(placeOf(board, board.sources[source]))
          ),
          Array.map(targets, (target) =>
            h.span
              .class("links-socket")
              .key(`to-${target}`)
              .attrs({ "aria-hidden": "true", "data-target": target, "data-linked": links[target] })
              .style(placeOf(board, board.targets[target]))
          )
        )
    }

    const Written = ({ errors = [], lines }: Code) =>
      h.pre
        .ref(CodeRef)
        .class("code")
        .attrs({ tabindex: "-1", role: "group", "aria-label": "The code" })
        .children(
          h.code.children(
            Array.flatMap(lines, (line, index) => {
              const target = inputOf(line, index, lines)
              return [
                lineOf(h, line).children(
                  Array.map(line, (token, at) =>
                    target !== undefined && at === valueAt
                      ? h.span
                          .class("wired")
                          .attr("data-wire", typeOf(links[target]))
                          .children(
                            Choice(h, {
                              key: target,
                              props: {
                                name: `What ${target} gets`,
                                value: links[target],
                                options: outputs,
                                look: "code"
                              },
                              onEmit: { Picked: ({ value }) => Message.Picked({ target, source: value }) }
                            })
                          )
                      : CodeToken(h, token)
                  )
                ),
                ...Array.map(
                  Array.filter(errors, (error) => error.line === index),
                  // What follows says the same of the types inside.
                  ({ text }) => h.span.class("problem").children(Array.headNonEmpty(String.split(text, "\n")))
                )
              ]
            })
          )
        )

    return h.div.class("links").children(
      h.div.class("links-canvas canvas-scope").children(
        Array.map(forms, (form) => Nodes(form)),
        h.div
          .class("links-repair")
          .children(
            isWrong(kept) &&
              Button(h, { look: "outline", small: true, onPress: Message.ClickedRepair() }).children(
                "Put the wires right"
              )
          )
      ),
      Array.flatMap(
        Option.toArray(
          Array.findFirst(ways, (way) => way.links.samples === links.samples && way.links.vae === links.vae)
        ),
        (way) => [
          h.div.class("links-code sample").key("code").children(Written(way.code)),
          h.figure
            .class("links-json sample")
            .key("json")
            .children(
              h.figcaption.class("sample-file").children("The same node in JSON"),
              h.pre
                .class("code")
                .children(
                  h.code.children(
                    Array.map(jsonOf(way), (line) =>
                      lineOf(h, line).children(Array.map(line, (token) => CodeToken(h, token)))
                    )
                  )
                )
            ),
          h.div
            .class("links-answers")
            .key("answers")
            .attr("role", "status")
            .children(
              h.p.children(
                Array.isReadonlyArrayNonEmpty(way.answers)
                  ? "Nothing here looks wrong. ComfyUI answers, once you send it:"
                  : "ComfyUI takes it, and runs it."
              ),
              Array.map(way.answers, (answer) => h.p.class("problem").key(answer).children(answer))
            )
        ]
      )
    )
  }
})
