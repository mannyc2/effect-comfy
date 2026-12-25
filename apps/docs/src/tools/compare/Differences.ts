/** What is different as code, node by node: the lines of the one go, and the lines of the other come. */
import { Array, Option } from "effect"
import { Html } from "effect/ui/html"
import { CodeToken, lineOf } from "../../ui/Code.ts"
import type { Comparison, Matter, Part } from "./Comparison.ts"
import type { Handlers } from "./Graph.ts"
import type { Hunk, HunkLine } from "./hunks.ts"

/** Where a difference is told, by the first of its nodes. */
export const DifferenceRef = Html.ref("Difference", "article")

const names: Readonly<Record<Matter, string>> = {
  models: "Models",
  making: "How it is made",
  asked: "What it is asked for"
}
const order: ReadonlyArray<Matter> = ["models", "making", "asked"]

const Line = <M>(h: Html.H<M>, { isAfterMore, line, whose }: HunkLine) => {
  const code = lineOf(h, line).children(Array.map(line, (token) => CodeToken(h, token)))
  const sign = h.span.class("sign").attr("aria-hidden", "true")
  return h.span
    .class("hunk-line", `is-${whose}`, isAfterMore && "is-after-more")
    .children(
      whose === "a"
        ? [sign.children("\u{2212}"), h.del.children(code)]
        : whose === "b"
          ? [sign.children("+"), h.ins.children(code)]
          : [sign, code],
      "\n"
    )
}

const Difference = <M>(
  h: Html.H<M>,
  { lines }: Hunk,
  part: Part,
  /** What it is in place of. */
  instead: Part | undefined,
  state: "none" | "pointed" | "chosen",
  a: string,
  b: string,
  { onLeave, onPick, onPoint }: Handlers<M>
) => {
  const first = part.id
  return h.article
      .class("difference", state !== "none" && `is-${state}`)
      .ref(DifferenceRef.at(first))
      .attr("data-part", first)
      .on("pointerenter", onPoint(first))
      .on("pointerleave", onLeave)
      .children(
        h.h3.children(
          h.button
            .attrs({ type: "button", "aria-pressed": `${state === "chosen"}` })
            .on("click", onPick(first))
            .on("focus", onPoint(first))
            .on("blur", onLeave)
            .children(part.title),
          h.span.children(
            instead !== undefined
              ? ` in place of ${instead.title}`
              : part.whose === "both"
                ? ""
                : ` only in ${part.whose === "a" ? a : b}`
          )
        ),
        h.pre.class("code").children(h.code.children(Array.map(lines, (line, index) => Line(h, line).key(`${index}`)))),
        h.span.class("difference-end").attrs({ "data-wire": part.type, "aria-hidden": "true" })
      )
}

const partsOf = new WeakMap<Comparison, ReadonlyMap<string, Part>>()
const partsIn = (comparison: Comparison): ReadonlyMap<string, Part> => {
  const known = partsOf.get(comparison) ?? new Map(Array.map(comparison.parts, (part) => [part.id, part] as const))
  partsOf.set(comparison, known)
  return known
}

/** The nodes that a part of the graph is told of with: those of one that took another's place are told together. */
export const hunkOf = ({ hunks }: Comparison, id: string): Option.Option<Hunk> =>
  Array.findFirst(hunks, ({ parts }) => Array.contains(parts, id))

export const Differences = <M>(
  h: Html.H<M>,
  options: {
    readonly comparison: Comparison
    /** Only the first so many. */
    readonly most: number
    readonly chosen: string | undefined
    readonly pointed: string | undefined
    readonly titles: { readonly a: string; readonly b: string }
    readonly handlers: Handlers<M>
  }
) => {
  const { chosen, comparison, handlers, most, pointed, titles } = options
  const parts = partsIn(comparison)
  const shown = Array.take(comparison.hunks, most)
  const matterOf = ({ parts: [first] }: Hunk): Matter => parts.get(first)?.matter ?? "making"
  return h.div.class("differences").children(
    Array.map(order, (matter) => {
      const own = Array.filter(shown, (hunk) => matterOf(hunk) === matter)
      return (
        own.length > 0 &&
        h.section
          .key(matter)
          .attr("aria-labelledby", matter)
          .children(
            h.h2.attr("id", matter).children(names[matter]),
            Array.map(own, (hunk) => {
              const has = (id: string | undefined) => id !== undefined && Array.contains(hunk.parts, id)
              const [first, second] = hunk.parts
              const part = parts.get(first)
              return part === undefined ? undefined : h.div
                .key(first)
                .children(
                  h.lazy(
                    Difference<M>,
                    hunk,
                    part,
                    second === undefined ? undefined : parts.get(second),
                    has(chosen) ? "chosen" : has(pointed) ? "pointed" : "none",
                    titles.a,
                    titles.b,
                    handlers
                  )
                )
            })
          )
      )
    })
  )
}
