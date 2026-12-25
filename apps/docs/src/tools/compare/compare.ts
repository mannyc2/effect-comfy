/** Compares two workflows. Finding the layout of the graph that has both is nearly all that it takes. */
import { Array, Effect, Option, Order, Record } from "effect"
import { Layout, WorkflowGeometry, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { ApiWorkflow, EditorWorkflow } from "effect-comfy/workflow"
import type { Box } from "../../data/Doc.ts"
import { modelsOf } from "../../describe/models.ts"
import { type Specs, typescript } from "../../engine/code.ts"
import { placed, placementOf } from "../../engine/placement.ts"
import { framed } from "../../engine/placing.ts"
import type { Change, Comparison, Drawn, Matter, Part, Side } from "./Comparison.ts"
import { hunksOf } from "./hunks.ts"
import { asked, namesIn, type Pair, pairsOf, renamed, telling, type Unlike } from "./pairs.ts"
import { type Settled, settled } from "./settled.ts"
import { isFile, textOf } from "./texts.ts"
import { type Sides, unite } from "./unite.ts"

/** For a column beside the code, above the two results. */
const placing: WorkflowImage.Options = { ...framed, layout: Layout.tidy, size: { width: 860, height: 640 } }

const matters: ReadonlyArray<Matter> = ["models", "making", "asked"]

// More of a prompt than this says nothing more in a list.
const longest = 160
const cut = (words: string): string => (words.length > longest ? `${words.slice(0, longest).trimEnd()}…` : words)

const round = (value: number): number => Math.round(value * 10) / 10
const boxed = ({ height, width, x, y }: Box): Box => ({
  x: round(x),
  y: round(y),
  width: round(width),
  height: round(height)
})
const around = (boxes: ReadonlyArray<Box>): Box => {
  const [left, top] = [Math.min(...Array.map(boxes, ({ x }) => x)), Math.min(...Array.map(boxes, ({ y }) => y))]
  return {
    x: left,
    y: top,
    width: Math.max(...Array.map(boxes, ({ width, x }) => x + width)) - left,
    height: Math.max(...Array.map(boxes, ({ height, y }) => y + height)) - top
  }
}

const drawnFrom = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView) {
  const { bounds, nodes, picture } = yield* WorkflowGeometry.make(view, framed)
  const scene = yield* WorkflowImage.scene(view, framed)
  const drawn: Drawn = {
    drawing: { at: { x: round(-picture.x), y: round(-picture.y) }, scene },
    boxes: Record.fromEntries(Array.map(nodes, ({ box, id }) => [id, boxed(box)] as const))
  }
  return { drawn, bounds }
})

export interface Given {
  readonly workflow: ApiWorkflow.Nodes
  /** As its file has it, which says where to get the models. */
  readonly editor: EditorWorkflow.EditorWorkflow
}

export const compare = Effect.fnUntraced(function* (given: Sides<Given>, specs: Specs) {
  const [a, b] = [settled(given.a.workflow), settled(given.b.workflow)]
  const pairs = pairsOf(a.workflow, b.workflow, specs)
  const names = { a: namesIn(pairs, "a"), b: namesIn(pairs, "b") }

  const viewOf = (workflow: ApiWorkflow.Nodes) =>
    Effect.flatMap(EditorWorkflow.fromApi(workflow, specs, { nodeIds: "keep", unplaceable: "drop" }), (editor) =>
      WorkflowView.make(editor, specs)
    )
  const views = { a: yield* viewOf(renamed(a.workflow, names.a)), b: yield* viewOf(renamed(b.workflow, names.b)) }

  const nodesOf = { a: a.workflow, b: b.workflow }
  const titleIn = (workflow: ApiWorkflow.Nodes, id: string): string =>
    Option.match(Record.get(workflow, id), {
      onNone: () => id,
      onSome: ({ _meta: meta, class_type: classType }) =>
        meta?.title ?? Option.getOrElse(Option.flatMap(Record.get(specs, classType), (spec) => Option.fromUndefinedOr(spec.displayName)), () => classType)
    })
  const linkOf = (side: "a" | "b", { [side]: value }: Unlike) => ApiWorkflow.followLink(nodesOf[side], value)
  const outputOf = (side: "a" | "b", { id, slot }: ApiWorkflow.LinkSource): string =>
    Option.getOrElse(
      Option.flatMap(
        Option.flatMap(Record.get(nodesOf[side], id), (node) => Record.get(specs, node.class_type)),
        ({ outputs }) => Option.map(Array.get(outputs, slot), ({ name }) => name)
      ),
      () => `output ${slot + 1}`
    )
  const wordsOf = (side: "a" | "b", unlike: Unlike): Option.Option<string> =>
    unlike[side] === undefined
      ? Option.none()
      : Option.some(
          Option.match(linkOf(side, unlike), {
            onNone: () => textOf(unlike[side]),
            onSome: (link) => {
              const title = titleIn(nodesOf[side], link.id)
              const other = side === "a" ? "b" : "a"
              const isSame = Option.exists(linkOf(other, unlike), ({ id }) => titleIn(nodesOf[other], id) === title)
              return isSame ? `${outputOf(side, link)} from ${title}` : `from ${title}`
            }
          })
        )

  const united = unite({
    pairs,
    views,
    // Two wires are to be seen as they are. Next to a value, one is said.
    says: (side, unlike) =>
      Option.isSome(linkOf("a", unlike)) && (unlike.b === undefined || Option.isSome(linkOf("b", unlike)))
        ? Option.none()
        : Option.isSome(linkOf("b", unlike)) && unlike.a === undefined
          ? Option.none()
          : wordsOf(side, unlike)
  })
  const placement = placementOf(yield* WorkflowImage.place(united.roomy, placing))
  const [inA, inBoth, inB] = yield* Effect.all([
    drawnFrom(placed(united.views.a, placement)),
    drawnFrom(placed(united.views.both, placement)),
    drawnFrom(placed(united.views.b, placement))
  ])

  const isShown = (side: "a" | "b") => {
    const shown = new Set(
      Array.flatMap(pairs, (pair) => Array.map(pair.unlike, ({ key }) => `${pair[side] ?? ""} ${key}`))
    )
    return (node: string, input: string) => shown.has(`${node} ${input}`)
  }
  const hunks = hunksOf({
    pairs,
    a: { workflow: a.workflow, code: yield* typescript(a.workflow, specs, isShown("a")) },
    b: { workflow: b.workflow, code: yield* typescript(b.workflow, specs, isShown("b")) }
  })

  const filesIn = ({ a: one, b: other, whose }: Pair): ReadonlyArray<string> => {
    const node = whose === "a" ? Record.get(a.workflow, one ?? "") : Record.get(b.workflow, other ?? "")
    return whose === "both" || Option.isNone(node)
      ? []
      : Array.map(
          Array.filter(Record.values(node.value.inputs), (value) => isFile(value)),
          (file) => textOf(file)
        )
  }
  const matterOf = (pair: Pair, files: ReadonlyArray<string>): Option.Option<Matter> => {
    const tells = telling(pair)
    return files.length > 0 || Array.some(tells, (each) => isFile(each.a) || isFile(each.b))
      ? Option.some("models")
      : pair.whose !== "both" || tells.length > 0
        ? Option.some("making")
        : asked(pair).length > 0
          ? Option.some("asked")
          : Option.none()
  }
  const typeOf = (id: string): string =>
    Option.getOrElse(
      Option.flatMap(
        Array.findFirst(united.views.both.nodes, (node) => node.id === id),
        ({ inputs, outputs }) =>
          Option.map(
            Option.orElse(Array.head(outputs), () => Array.head(inputs)),
            ({ type }) => type
          )
      ),
      () => ""
    )
  const parts = Array.map(pairs, (pair): Part => {
    const files = filesIn(pair)
    return {
      id: pair.id,
      whose: pair.whose,
      title: pair.whose === "a" ? titleIn(a.workflow, pair.a ?? "") : titleIn(b.workflow, pair.b ?? ""),
      classType: pair.classType,
      type: typeOf(pair.id),
      files,
      changes: Array.getSomes(
        Array.map(pair.unlike, (unlike) =>
          unlike.about === "follows"
            ? Option.none()
            : Option.some<Change>({
                key: unlike.key,
                about: unlike.about,
                ...Record.getSomes({
                  a: Option.map(wordsOf("a", unlike), (words) => cut(words)),
                  b: Option.map(wordsOf("b", unlike), (words) => cut(words))
                })
              })
        )
      ),
      ...Record.getSomes({ matter: matterOf(pair, files), instead: Option.fromUndefinedOr(pair.instead) })
    }
  })
  const matterFor = new Map(Array.map(parts, ({ id, matter }) => [id, matters.indexOf(matter ?? "asked")] as const))

  const partnerOf = new Map(Array.getSomes(Array.map(pairs, (pair) => Option.all([Option.fromUndefinedOr(pair.b), Option.fromUndefinedOr(pair.a)]))))
  /** The value that an input of the first gets, as the first writes it. */
  const givenTo = (unlike: Unlike): Option.Option<unknown> =>
    Option.match(linkOf("b", unlike), {
      onNone: () => Option.fromUndefinedOr(unlike.b),
      onSome: ({ id, slot }) => Option.map(Option.fromUndefinedOr(partnerOf.get(id)), (source) => [source, slot])
    })
  // Whoever takes the settings of another workflow has a prompt of their own.
  const isTelling = Array.some(pairs, (pair) => telling(pair).length > 0)
  const patch = Record.fromEntries(
    Array.getSomes(
      Array.map(pairs, (pair) => {
        const { a: id } = pair
        const unlike = isTelling ? telling(pair) : asked(pair)
        const inputs = Record.getSomes(
          Record.fromEntries(Array.map(unlike, (each) => [each.key, givenTo(each)] as const))
        )
        return id === undefined || Record.isEmptyRecord(inputs) ? Option.none() : Option.some([id, inputs] as const)
      })
    )
  )

  const sideOf = ({ editor, workflow }: Given, { off, workflow: runs }: Settled): Side => ({
    size: Record.size(runs),
    off: Array.map(off, (id) => titleIn(workflow, id)),
    files: modelsOf(runs, editor)
  })
  const comparison: Comparison = {
    a: sideOf(given.a, a),
    b: sideOf(given.b, b),
    parts,
    hunks: Array.sortWith(hunks, ({ parts: [first] }) => matterFor.get(first) ?? 0, Order.Number),
    graph: {
      box: boxed(around([inA.bounds, inBoth.bounds, inB.bounds])),
      a: inA.drawn,
      both: inBoth.drawn,
      b: inB.drawn,
      loud: [
        ...Array.map(united.loud.nodes, (id) => `node-${id}`),
        ...Array.map(united.loud.links, (id) => `link-${id}`)
      ]
    },
    patch
  }
  return comparison
})
