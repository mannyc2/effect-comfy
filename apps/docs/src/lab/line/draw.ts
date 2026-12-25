/** The record of a run, drawn: both sides' lifelines, and what went from one to the other. */
import { Array, Effect, Option, Predicate, Struct } from "effect"
import { Diagram, Scene } from "effect-diagram"
import { type Model_, Sequence } from "effect-diagram/types/sequence"
import { danger, paper } from "../../diagram/paper.ts"
import { type Form, forms } from "./forms.ts"
import type { Row } from "./story.ts"

type Mark = Scene.Mark

const over = { side: "over", at: "you", and: "comfy" } as const

const isNote = ({ kind }: Row): boolean => kind === "out" || kind === "in"

const stepOf = (row: Row): NonNullable<Model_["steps"]>[number] => {
  const { id, isLost, kind, text } = row
  return isNote(row)
    ? { type: "note", id, ...over, text }
    : {
        type: "message",
        id,
        ...(kind === "ask" ? { from: "you", to: "comfy" } : { from: "comfy", to: "you", line: "dotted" }),
        text,
        ...(isLost && { head: "cross" })
      }
}

/** How much closer the rows are than the type sets them, as many of them have to be seen at once. */
const closer = 9
const lineIn = (y: number, height: number, x: number): Scene.Outline => ({
  contours: [{ points: [x, y, x, y + height / 3, x, y + (height * 2) / 3, x, y + height], closed: false }],
  fillRule: "nonzero"
})

/** A time without a connection is one field, from the words that begin it to those that end it. */
const outages = (rows: ReadonlyArray<Row>, marks: ReadonlyArray<Mark>, end: number): ReadonlyArray<Mark> => {
  const box = ({ id }: Row) =>
    Option.filter(
      Array.findFirst(marks, (mark) => mark.part === `steps/${id}` && Predicate.isTagged(mark, "Rect")),
      (mark) => Predicate.isTagged(mark, "Rect")
    )
  return Array.getSomes(
    Array.map(rows, (out, index) =>
      Option.map(
        Option.filter(box(out), () => out.kind === "out"),
        (first): Mark => {
          const back = Array.findFirst(Array.drop(rows, index), ({ kind }) => kind === "in")
          const bottom = Option.match(
            Option.flatMap(back, (row) => box(row)),
            { onNone: () => end, onSome: ({ height, y }) => y + height }
          )
          return {
            _tag: "Rect",
            id: `outages/${out.id}`,
            part: `outages/${out.id}`,
            role: "group",
            x: first.x,
            y: first.y,
            width: first.width,
            height: bottom - first.y,
            radius: 9,
            paint: { fill: "subtle" }
          }
        }
      )
    )
  )
}

const crossed = { fill: "none", stroke: "danger", strokeWidth: 2.75 } as const

/**
 * The page has the two devices over the lifelines, so the drawing goes without
 * heads of its own. The rows move together, and what got lost is marked as such.
 */
const finished = (scene: Scene.Scene, rows: ReadonlyArray<Row>): Scene.Scene => {
  const up = (index: number, y: number): number => y - index * closer
  const height = scene.height - rows.length * closer
  const rowOf = new Map<string, number>(Array.map(rows, ({ id }, index) => [`steps/${id}`, index]))
  const marks = Array.flatMap(scene.marks, (mark): ReadonlyArray<Mark> => {
    if (mark.role === "lane" && Predicate.isTagged(mark, "Path")) {
      const [x = 0, y = 0] = mark.outline.contours[0]?.points ?? []
      return [{ ...mark, outline: lineIn(y, height - y - 8, x) }]
    }
    const index = rowOf.get(mark.part ?? "")
    if (index === undefined) {
      return []
    }
    if (Predicate.isTagged(mark, "Text")) {
      const font = Option.exists(Array.get(rows, index), (row) => isNote(row))
        ? Struct.assign(mark.font, { weight: 600 })
        : mark.font
      return [{ ...mark, font, y: up(index, mark.y) }]
    }
    if (Predicate.isTagged(mark, "Rect")) {
      return [{ ...mark, y: up(index, mark.y) }]
    }
    const isCross = Option.getOrUndefined(Array.get(rows, index))?.isLost === true && /\.head\d*$/.test(mark.id)
    return [{ ...mark, ...(isCross && { paint: crossed }), transform: [1, 0, 0, 1, 0, -index * closer] }]
  })
  const [lanes, others] = [
    Array.filter(marks, ({ role }) => role === "lane"),
    Array.filter(marks, ({ role }) => role !== "lane")
  ]
  return Scene.modify(scene, ({ palette }) => ({
    height,
    // A scene has only the colors that its type used.
    palette: { ...palette, danger },
    marks: [...outages(rows, others, height - 14), ...lanes, ...Array.filter(others, ({ _tag }) => _tag !== "Rect")]
  }))
}

export const drawRecord = (rows: ReadonlyArray<Row>, form: Form) => {
  const { device, width } = forms[form]
  return Diagram.draw(
    Sequence,
    {
      participants: [
        { id: "you", label: "Your program" },
        { id: "comfy", label: "ComfyUI" }
      ],
      steps: Array.map(rows, (row) => stepOf(row))
    },
    {
      width,
      look: paper,
      layout: { edgeLabels: "beside", rules: [{ _tag: "Size", targets: ["you", "comfy"], width: device }] }
    }
  ).pipe(Effect.map(({ scene }) => finished(scene, rows)))
}
