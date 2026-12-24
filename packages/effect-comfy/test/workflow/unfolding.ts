/**
 * Workflows with a subgraph that has an input for a choice whose options add
 * inputs, or for a list that grows. What comes with those is on the subgraph's
 * node then, and no longer on the node inside. The tests expect of each what
 * ComfyUI 0.48's editor (ComfyUI_frontend 1.61.13) made of it.
 */
import type { Array } from "effect"
import { Samples } from "../../src/testing/index.ts"

/** The classes of the samples, and two more of ComfyUI 0.48, cut short: a choice, one of whose options adds a list, and a list. */
export const definitions = {
  ...Samples.objectInfo,
  Seedream: {
    name: "Seedream",
    input: {
      required: {
        prompt: ["STRING", { default: "", multiline: true }],
        model: [
          "COMFY_DYNAMICCOMBO_V3",
          {
            options: [
              { key: "5.5", inputs: { required: { seed: ["INT", { default: 42, control_after_generate: true }] } } },
              {
                key: "5.0 pro",
                inputs: {
                  required: {
                    size: ["COMBO", { options: ["1K", "2K", "4K"], default: "2K", display_name: "how large" }],
                    images: [
                      "COMFY_AUTOGROW_V3",
                      {
                        template: {
                          input: { required: { image: ["IMAGE", {}] } },
                          names: ["image_1", "image_2", "image_3"],
                          min: 0
                        }
                      }
                    ],
                    seed: ["INT", { default: 42, control_after_generate: true }],
                    color: ["COLOR", { default: "#ffffff", socketless: true }],
                    watermark: ["BOOLEAN", { default: false, advanced: true }]
                  }
                }
              },
              { key: "4.5", inputs: { required: {} } }
            ]
          }
        ]
      }
    },
    output: ["IMAGE"]
  },
  BatchImagesNode: {
    name: "BatchImagesNode",
    display_name: "Batch Images",
    input: {
      required: {
        images: [
          "COMFY_AUTOGROW_V3",
          { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 1, max: 50 } }
        ]
      }
    },
    output: ["IMAGE"]
  }
}

const choice = "COMFY_DYNAMICCOMBO_V3"
const list = "COMFY_AUTOGROW_V3"

/** An input of a node, and the link that ends there. */
const socket = (name: string, type: string, link: number | null = null) => ({ name, type, link })

/** One beside a widget. */
const field = (name: string, type: string, link: number | null = null) => ({ name, type, widget: { name }, link })

const outputs = [{ name: "IMAGE", type: "IMAGE" }]

/** An output or an input of a node: the node's id and the number of the slot. */
type End = readonly [node: number, slot: number]

const wire = (id: number, [origin_id, origin_slot]: End, [target_id, target_slot]: End, type = "IMAGE") => ({
  id,
  origin_id,
  origin_slot,
  target_id,
  target_slot,
  type
})

const link = (id: number, [origin, slot]: End, [target, into]: End, type = "IMAGE") =>
  [id, origin, slot, target, into, type] as const

/** A node that loads a picture. */
const picture = (id: number) => ({
  id,
  type: "LoadImage",
  pos: [0, id * 200],
  size: [270, 100],
  outputs,
  widgets_values: ["cat.png", "image"]
})

/** A node that makes a picture. These links feed its model, for which it held an option with a seed, and its prompt. */
const seedream = (id: number, from: number, prompt: number | null = null) => ({
  id,
  type: "Seedream",
  pos: [400, id * 400],
  size: [270, 500],
  inputs: [field("prompt", "STRING", prompt), field("model", choice, from)],
  outputs,
  widgets_values_named: { prompt: "a fox", model: "5.5", "model.seed": 7, control_after_generate: "fixed" }
})

const panels = { inputNode: { bounding: [0, 0, 120, 80] }, outputNode: { bounding: [900, 0, 120, 80] } }

/** A subgraph with an input, "engine", for the model of a Seedream (node 21). */
const engine = {
  id: "engine",
  name: "Engine",
  ...panels,
  inputs: [{ name: "engine", type: choice }],
  outputs,
  nodes: [seedream(21, 3)],
  links: [wire(1, [21, 0], [-20, 0]), wire(3, [-10, 0], [21, 1], choice)]
}

/** The same with a second Seedream (22) that has the same model. */
const engines = {
  ...engine,
  id: "engines",
  nodes: [...engine.nodes, seedream(22, 4)],
  links: [...engine.links, wire(4, [-10, 0], [22, 1], choice)]
}

/** The same with an input, "words", for the prompt too. */
const director = {
  ...engine,
  id: "director",
  inputs: [...engine.inputs, { name: "words", type: "STRING" }],
  nodes: [seedream(21, 3, 4)],
  links: [...engine.links, wire(4, [-10, 1], [21, 0], "STRING")]
}

/** The same with an input, "picture", for what the option adds: the node inside keeps that. */
const furnished = {
  ...engine,
  id: "furnished",
  inputs: [{ name: "picture", type: "IMAGE" }, ...engine.inputs],
  nodes: [
    {
      ...seedream(21, 3),
      inputs: [
        ...seedream(21, 3).inputs,
        field("model.size", "COMBO"),
        socket("model.images", list),
        socket("model.images.image_1", "IMAGE", 4),
        socket("model.images.image_2", "IMAGE"),
        field("model.seed", "INT"),
        field("model.color", "COLOR"),
        field("model.watermark", "BOOLEAN")
      ],
      widgets_values_named: { prompt: "a fox", model: "5.0 pro", "model.size": "1K", "model.seed": 7 }
    }
  ],
  links: [wire(1, [21, 0], [-20, 0]), wire(3, [-10, 1], [21, 1], choice), wire(4, [-10, 0], [21, 4])]
}

/** A subgraph with an input, "how", for that of a node (31) of the first. */
const outer = {
  id: "outer",
  name: "Outer",
  ...panels,
  inputs: [{ name: "how", type: choice }],
  outputs,
  nodes: [
    {
      id: 31,
      type: "engine",
      pos: [400, 0],
      size: [270, 500],
      inputs: [field("engine", choice, 3)],
      outputs,
      widgets_values_named: { engine: "5.5", "engine.seed": 8 }
    }
  ],
  links: [wire(1, [31, 0], [-20, 0]), wire(3, [-10, 0], [31, 0], choice)]
}

/** A subgraph with an input, "pictures", for the pictures that a node (41) puts together. */
const batch = {
  id: "batch",
  name: "Batch",
  ...panels,
  inputs: [{ name: "pictures", type: list }],
  outputs,
  nodes: [
    {
      id: 41,
      type: "BatchImagesNode",
      pos: [400, 0],
      size: [270, 500],
      inputs: [socket("images", list, 3)],
      outputs
    }
  ],
  links: [wire(1, [41, 0], [-20, 0]), wire(3, [-10, 0], [41, 0], list)]
}

/** A node of a subgraph, and what is linked to its inputs. */
type Outside = {
  readonly type?: string
  readonly size?: readonly [width: number, height: number]
  readonly inputs?: ReadonlyArray<object>
  readonly links?: ReadonlyArray<ReturnType<typeof link>>
  readonly held?: Readonly<Record<string, unknown>>
  readonly values?: ReadonlyArray<unknown>
}

/** Two pictures (1 and 2), a node (5) of the first of these subgraphs, and one that saves what it makes. */
const around = (
  { held, inputs = [], links = [], size = [270, 500], values }: Outside,
  ...subgraphs: Array.NonEmptyReadonlyArray<{ readonly id: string }>
) => ({
  last_node_id: 9,
  nodes: [
    picture(1),
    picture(2),
    {
      id: 5,
      type: subgraphs[0].id,
      pos: [400, 0],
      size,
      inputs,
      outputs,
      ...(held && { widgets_values_named: held }),
      ...(values && { widgets_values: values })
    },
    {
      id: 9,
      type: "SaveImage",
      pos: [800, 0],
      size: [270, 60],
      inputs: [socket("images", "IMAGE", 9)],
      widgets_values: ["out"]
    }
  ],
  links: [...links, link(9, [5, 0], [9, 0])],
  definitions: { subgraphs }
})

/** What a node has for an input `name` that chooses the option "5.0 pro", with a picture for its list. */
const pro = (name: string): Outside => ({
  inputs: [
    field(name, choice),
    field(`${name}.size`, "COMBO"),
    socket(`${name}.images`, list),
    socket(`${name}.images.image_1`, "IMAGE", 1),
    socket(`${name}.images.image_2`, "IMAGE"),
    field(`${name}.seed`, "INT"),
    field(`${name}.color`, "COLOR"),
    field(`${name}.watermark`, "BOOLEAN")
  ],
  links: [link(1, [1, 0], [5, 3])],
  held: {
    [name]: "5.0 pro",
    [`${name}.size`]: "4K",
    [`${name}.seed`]: 77,
    [`${name}.color`]: "#336699",
    [`${name}.watermark`]: true,
    control_after_generate: "fixed",
    "control_after_generate#1": "increment",
    "control_after_generate#2": "decrement"
  }
})

/** Its node holds another option than the one inside does. */
export const chosen = around(pro("engine"), engine)

/** The same for two nodes inside. */
export const several = around(pro("engine"), engines)

/** The same for a node in a subgraph in the subgraph. */
export const nested = around(pro("how"), outer, engine)

/** Its node has nothing of its own yet. */
export const untold = around({ inputs: [field("engine", choice)] }, engine)

/** Its node holds an option without inputs, and still has those of another, one of them linked. */
export const emptied = around({ ...pro("engine"), held: { engine: "4.5", "engine.size": "4K" } }, engine)

/** Its node holds the option of the one inside, and nothing for its seed. */
export const agreeing = around({ inputs: [field("engine", choice)], held: { engine: "5.5" } }, engine)

/** Its node has the inputs in another order and without the empty ones, and holds nothing for them. */
export const scattered = around(
  {
    inputs: [socket("engine.images.image_1", "IMAGE", 1), field("engine.seed", "INT", 2), field("engine", choice)],
    links: [link(1, [1, 0], [5, 0]), link(2, [2, 0], [5, 1])],
    held: { engine: "5.0 pro" }
  },
  engine
)

/** Its node has two pictures for the option's list. */
export const crowded = around(
  {
    inputs: [
      field("engine", choice),
      field("engine.size", "COMBO"),
      socket("engine.images", list),
      socket("engine.images.image_1", "IMAGE", 1),
      socket("engine.images.image_2", "IMAGE", 2),
      socket("engine.images.image_3", "IMAGE"),
      field("engine.seed", "INT"),
      field("engine.color", "COLOR"),
      field("engine.watermark", "BOOLEAN")
    ],
    links: [link(1, [1, 0], [5, 3]), link(2, [2, 0], [5, 4])],
    held: {
      engine: "5.0 pro",
      "engine.size": "1K",
      "engine.seed": 3,
      "engine.color": "#000000",
      "engine.watermark": false
    }
  },
  engine
)

/** The value of its node is in a list, as an older file has it. */
export const positioned = around({ inputs: [field("engine", choice)], values: ["5.0 pro"] }, engine)

/** The same with a second value, for the prompt. */
export const older = around(
  { inputs: [field("engine", choice), field("words", "STRING")], values: ["5.0 pro", "a cat"] },
  director
)

/** Its node holds a choice alone. What comes with it is on the node inside. */
export const kept = around(
  {
    inputs: [socket("picture", "IMAGE", 1), field("engine", choice)],
    links: [link(1, [1, 0], [5, 0])],
    held: { engine: "5.0 pro" }
  },
  furnished
)

/** Its node has two pictures for the list. */
export const listed = around(
  {
    inputs: [
      socket("pictures", list),
      socket("pictures.image0", "IMAGE", 1),
      socket("pictures.image1", "IMAGE", 2),
      socket("pictures.image2", "IMAGE")
    ],
    links: [link(1, [1, 0], [5, 1]), link(2, [2, 0], [5, 2])]
  },
  batch
)
