/** Every way to link three nodes: the compiler's word on the code, ComfyUI's on the JSON, and the nodes as they look. */
import { Array, Effect, Option, Record, Schema, String } from "effect"
import { ComfyClient, ComfyError } from "effect-comfy"
import { WorkflowGeometry, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { DryRun } from "effect-comfy/testing"
import { type ApiWorkflow, EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { withLayer } from "../../src/app/withLayer.ts"
import { framed } from "../../src/engine/placing.ts"
import { type Board, type Links, right, Source, Way, Wiring } from "../../src/lab/links/Wiring.ts"
import { jsonOf } from "../../src/value/json.ts"
import { publishData } from "../files.ts"
import { nodeSpecs } from "../specs.ts"
import { TypeScript } from "../typescript.ts"

const checkpoint = "sd_xl_base_1.0.safetensors"

const codeOf = ({ samples, vae }: Links): string => `import * as Nodes from "./nodes.ts"
// ---cut---
const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
  ckpt_name: "${checkpoint}"
})
const latent = Nodes.EmptyLatentImage({
  width: 1024,
  height: 1024
})
const image = Nodes.VAEDecode({
  samples: ${samples},
  vae: ${vae}
})
`

const ends: Readonly<Record<Source, readonly [node: string, output: number]>> = {
  model: ["1", 0],
  clip: ["1", 1],
  vae: ["1", 2],
  latent: ["2", 0]
}
const workflowOf = ({ samples, vae }: Links) => ({
  "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: checkpoint } },
  "2": { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } },
  "3": { class_type: "VAEDecode", inputs: { samples: [...ends[samples]], vae: [...ends[vae]] } },
  "4": { class_type: "PreviewImage", inputs: { images: ["3", 0] } }
})
const written = ([node, output]: readonly [string, number]): string => `["${node}", ${output}]`

/** What ComfyUI answers to a workflow that it refuses. */
const answersTo = (workflow: ApiWorkflow.ApiWorkflow) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    return yield* comfy("QueuePrompt", { workflow }).pipe(
      Effect.as(Array.empty<string>()),
      // The first line says that there is something wrong, and each of the others what.
      Effect.catchTag("PromptValidationError", (error) =>
        Effect.succeed(
          Array.map(Array.drop(String.split(ComfyError.formatValidationError(error), "\n"), 1), (line) =>
            String.trim(line)
          )
        )
      )
    )
  })

const wayOf = Effect.fnUntraced(function* (links: Links) {
  const { read } = yield* TypeScript
  const isWrong = links.samples !== right.samples || links.vae !== right.vae
  return Way.make({
    links,
    code: yield* read(`links-${links.samples}-${links.vae}.ts`, codeOf(links), { isWrong }),
    json: { samples: written(ends[links.samples]), vae: written(ends[links.vae]) },
    answers: yield* answersTo(workflowOf(links))
  })
})

type Place = { readonly x: number; readonly y: number; readonly width: number }
type Places = Readonly<Record<string, Place>>
const places: Readonly<Record<"wide" | "narrow", Places>> = {
  wide: {
    "1": { x: 0, y: 0, width: 280 },
    "2": { x: 0, y: 288, width: 280 },
    "3": { x: 396, y: 172, width: 190 }
  },
  narrow: {
    "1": { x: 0, y: 0, width: 252 },
    "2": { x: 0, y: 160, width: 214 },
    "3": { x: 258, y: 344, width: 150 }
  }
}

const boardOf = Effect.fnUntraced(function* (specs: Readonly<Record<string, NodeSpec.NodeSpec>>, at: Places) {
  const { "4": _shown, ...workflow } = workflowOf(right)
  const bare = yield* WorkflowView.make(yield* EditorWorkflow.fromApi(workflow, specs), specs)
  const view: WorkflowView.WorkflowView = {
    ...bare,
    nodes: Array.map(bare.nodes, (node) =>
      Option.match(Record.get(at, node.id), {
        onNone: () => node,
        onSome: ({ width, x, y }) => ({ ...node, position: { x, y }, size: Option.some({ x: width, y: 0 }) })
      })
    ),
    links: []
  }
  const { nodes, picture } = yield* WorkflowGeometry.make(view, framed)
  const scene = yield* WorkflowImage.scene(view, framed)
  const socket = (node: string, side: "inputs" | "outputs", name: string) =>
    Option.gen(function* () {
      const found = yield* Array.findFirst(nodes, ({ id }) => id === node)
      const own = yield* Array.findFirst(found[side], (each) => each.name === name)
      const { x, y } = yield* own.at
      const { color, type } = own
      return { x: x * picture.scale + picture.x, y: y * picture.scale + picture.y, type, color }
    })
  return yield* Effect.fromOption(
    Option.map(
      Option.all({
        sources: Option.all({
          model: socket("1", "outputs", "MODEL"),
          clip: socket("1", "outputs", "CLIP"),
          vae: socket("1", "outputs", "VAE"),
          latent: socket("2", "outputs", "LATENT")
        }),
        targets: Option.all({ samples: socket("3", "inputs", "samples"), vae: socket("3", "inputs", "vae") }),
        node: Option.map(
          Array.findFirst(nodes, ({ id }) => id === "3"),
          ({ box: { height, width, x, y } }) => ({
            x: x * picture.scale + picture.x,
            y: y * picture.scale + picture.y,
            width: width * picture.scale,
            height: height * picture.scale
          })
        )
      }),
      (sockets): Board => ({ scene, ...sockets })
    )
  )
})

const names = Source.literals

export const links = Effect.gen(function* () {
  const { definitions, specs } = yield* nodeSpecs
  const classes = Record.filter(definitions, (_, name) =>
    Array.contains(["CheckpointLoaderSimple", "EmptyLatentImage", "VAEDecode", "PreviewImage"], name)
  )
  // The recorded ComfyUI has no models. This one has the one that the code loads.
  const own = yield* Schema.decodeEffect(Schema.fromJsonString(NodeSpec.ObjectInfo))(
    String.replace(jsonOf(classes), /"ckpt_name":\[\[[^\]]*\]/, `"ckpt_name":[["${checkpoint}"]`)
  )
  const ways = yield* withLayer(
    Effect.forEach(
      Array.flatMap(names, (samples) => Array.map(names, (vae): Links => ({ samples, vae }))),
      (each) => wayOf(each)
    ),
    DryRun.layer({ objectInfo: own })
  )
  const boards = yield* Effect.all({ wide: boardOf(specs, places.wide), narrow: boardOf(specs, places.narrow) })
  yield* publishData("labs/links", Wiring, { boards, ways })
})
