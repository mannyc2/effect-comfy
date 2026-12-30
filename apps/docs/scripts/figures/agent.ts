/** The workflow that an agent calls, drawn for every choice of what it may set, and the call that the page starts with. */
import { Array, Effect, FileSystem, Option, Record, Schema, Stream, String, Predicate } from "effect"
import { WorkflowGeometry, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { ApiWorkflow, EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { Scene } from "effect-diagram"
import { workflow } from "../../samples/paint.ts"
import { paint } from "../../samples/tool.ts"
import { framed } from "../../src/engine/placing.ts"
import type { Box } from "../../src/data/Doc.ts"
import { Drawn, type DrawnNode, type Form } from "../../src/lab/agent/Drawn.ts"
import { fileOf, make } from "../../src/lab/agent/lab.ts"
import { Seen } from "../../src/lab/agent/Seen.ts"
import { type Param, params, usual } from "../../src/lab/agent/wishes.ts"
import { publishData } from "../files.ts"
import { nodeSpecs } from "../specs.ts"

const toolId = "tool"
/** The tool as a node, so that its wires make the inputs look as they do when something else sets them. */
const toolSpec = Effect.map(
  Schema.decodeEffect(NodeSpec.ObjectInfo)({
    [toolId]: {
      name: toolId,
      display_name: toolId,
      input: { required: {} },
      output: Array.map(params, (param) => (param === "prompt" ? "STRING" : "INT")),
      output_name: params
    }
  }),
  (definitions) => NodeSpec.fromObjectInfo(definitions)
)

/** Where the nodes are, by their titles. Those without a place are left out. */
interface Plan {
  readonly card: Box
  /** Under the node that saves it, or where there is room if that isn't there. */
  readonly made: Box
  readonly nodes: Readonly<Record<string, Omit<Box, "height">>>
  /** All of it is within this. */
  readonly width: number
  readonly height: number
}
const plans: { readonly wide: Plan; readonly narrow: Plan } = {
  wide: {
    card: { x: 0, y: 0, width: 262, height: 200 },
    made: { x: 850, y: 106, width: 220, height: 330 },
    nodes: {
      "Load Checkpoint": { x: 0, y: 330, width: 224 },
      Prompt: { x: 330, y: 0, width: 224 },
      Size: { x: 330, y: 180, width: 224 },
      Avoid: { x: 330, y: 370, width: 224 },
      KSampler: { x: 602, y: 0, width: 210 },
      "VAE Decode": { x: 602, y: 380, width: 180 },
      "Save Image": { x: 850, y: 0, width: 220 }
    },
    width: 1070,
    height: 500
  },
  narrow: {
    card: { x: 0, y: 0, width: 172, height: 200 },
    made: { x: 0, y: 300, width: 172, height: 252 },
    nodes: {
      Prompt: { x: 196, y: 286, width: 234 },
      Size: { x: 196, y: 446, width: 234 },
      KSampler: { x: 196, y: 628, width: 234 }
    },
    width: 430,
    height: 790
  }
}

const titleOf = (node: ApiWorkflow.ApiNode): string => {
  const meta = node["_meta"]
  return Predicate.hasProperty(meta, "title") && Predicate.isString(meta.title) ? meta.title : ""
}

/** `Prompt.text`: the node by its title, and the input. */
const inputOf = (param: Param): readonly [title: string, input: string] => {
  const [title, input = ""] = String.split(paint.settings.params[param].input, ".")
  return [title, input]
}

type Params = ReadonlyArray<Param>
const subsets = Array.reduce<Param, ReadonlyArray<Params>>(params, [[]], (all, param) => [
  ...all,
  ...Array.map(all, (each) => [...each, param])
])

const formOf = Effect.fnUntraced(function* (plan: Plan, specs: Readonly<Record<string, NodeSpec.NodeSpec>>) {
  const nodes = yield* Schema.decodeEffect(ApiWorkflow.ApiWorkflow)(workflow)

  const drawnWith = Effect.fnUntraced(function* (sets: ReadonlyArray<Param>) {
    const fed = Record.map(nodes, (node) => ({
      ...node,
      inputs: {
        ...node.inputs,
        ...Record.fromEntries(
          Array.getSomes(
            Array.map(sets, (param) => {
              const [title, input] = inputOf(param)
              return titleOf(node) === title
                ? Option.some([input, [toolId, params.indexOf(param)]] as const)
                : Option.none()
            })
          )
        )
      }
    }))
    const all = { ...specs, ...(yield* toolSpec) }
    const bare = yield* WorkflowView.make(
      yield* EditorWorkflow.fromApi({ ...fed, [toolId]: { class_type: toolId, inputs: {} } }, all),
      all
    )
    const view: WorkflowView.WorkflowView = {
      ...bare,
      nodes: Array.map(bare.nodes, (node) =>
        Option.match(Record.get(plan.nodes, node.title), {
          onNone: () => node,
          onSome: ({ width, x, y }) => ({ ...node, position: { x, y }, size: Option.some({ x: width, y: 0 }) })
        })
      )
    }
    const { links, nodes: found, picture } = yield* WorkflowGeometry.make(view, framed)
    const scene = yield* WorkflowImage.scene(view, framed)
    return { found, links, picture, scene }
  })

  const drawings = yield* Effect.forEach(subsets, (sets) =>
    Effect.map(drawnWith(sets), (drawn) => ({ sets, ...drawn }))
  )
  /** On the board, a point of the canvas is where it is there. The drawing has it a little further in. */
  const only = ({ picture, scene }: (typeof drawings)[number], isPart: (part: string) => boolean): Scene.Scene =>
    Scene.modify(Scene.translate(scene, { x: -picture.x, y: -picture.y }), ({ marks }) => ({
      width: plan.width,
      height: plan.height,
      marks: Array.filter(marks, ({ part }) => part !== undefined && isPart(part))
    }))

  const [first] = drawings
  if (first === undefined) {
    return yield* Effect.die("There is always the drawing without any")
  }
  const shown = Array.filter(first.found, ({ title }) => Record.has(plan.nodes, title))
  const isShown = (node: string): boolean => Array.some(shown, ({ id }) => id === node)
  const drawnNodes = Array.map(shown, ({ id, outputs, title }): DrawnNode => {
    const takes = Array.filter(params, (param) => inputOf(param)[0] === title)
    // Of the drawings that set the same of this node, any will do.
    const all = Array.map(drawings, (drawing) => ({ drawing, sets: Array.intersection(takes, drawing.sets) }))
    const own = Array.dedupeWith(all, (one, other) => Array.join(one.sets, ",") === Array.join(other.sets, ","))
    return {
      id,
      takes,
      saves: title === "Save Image",
      color: Option.match(Array.head(outputs), { onNone: () => "#e2e2e4", onSome: ({ color }) => color }),
      looks: Array.getSomes(
        Array.map(own, ({ drawing, sets }) =>
          Option.map(
            Array.findFirst(drawing.found, (node) => node.id === id),
            ({ box, inputs }) => ({
              sets,
              box,
              scene: only(drawing, (part) => part === `node-${id}`),
              sockets: Record.fromEntries(
                Array.getSomes(
                  Array.map(sets, (param) =>
                    Array.findFirst(inputs, ({ name }) => name === inputOf(param)[1]).pipe(
                      Option.flatMap(({ at }) => at),
                      Option.map((at) => [param, at] as const)
                    )
                  )
                )
              )
            })
          )
        )
      )
    }
  })
  return {
    width: plan.width,
    height: plan.height,
    card: plan.card,
    made: plan.made,
    wires: only(first, (part) =>
      Array.some(first.links, ({ from, id, to }) => part === `link-${id}` && isShown(from.nodeId) && isShown(to.nodeId))
    ),
    nodes: drawnNodes
  } satisfies Form
})

/** A page has the picture as a file. What came with the call would be the same picture again. */
const withFile = (seen: Seen, text: string): Seen =>
  Seen.guards.Answered(seen)
    ? Seen.cases.Answered.make({
        picture: { ...seen.picture, href: fileOf(text, seen.picture.width, seen.picture.height) }
      })
    : seen

export const agent = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const { specs } = yield* nodeSpecs
  const { narrow, wide } = yield* Effect.all({
    wide: formOf(plans.wide, specs),
    narrow: formOf(plans.narrow, specs)
  })
  const { run } = yield* make((file) => Effect.orDie(fs.readFile(`public${file}`)))
  const seen = yield* Stream.runCollect(run(usual))
  const prompt = Array.findFirst(seen, (each) =>
    Seen.guards.Called(each) ? Option.map(Record.get(each.sent, "prompt"), (text) => `${text}`) : Option.none()
  )
  yield* publishData("labs/agent", Drawn, {
    wide,
    narrow,
    seen: Array.map(seen, (each) =>
      withFile(
        each,
        Option.getOrElse(prompt, () => "")
      )
    )
  })
}).pipe(Effect.scoped)
