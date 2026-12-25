import { assert, describe, it } from "@effect/vitest"
import { Array, Option, Record } from "effect"
import { NodeSpec } from "../../src/workflow/index.ts"
import {
  countedAs,
  giversOf,
  isSocket,
  type NodeLinks,
  outputsOf,
  socketsOf,
  takersOf
} from "../../src/workflow/internal/nodeRanking.ts"

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

// Node classes by what they take and give, each input as ComfyUI defines it.
const classes = (
  given: Readonly<
    Record<
      string,
      {
        readonly takes?: Readonly<Record<string, unknown>>
        readonly mayTake?: Readonly<Record<string, unknown>>
        readonly gives?: ReadonlyArray<string>
        readonly named?: ReadonlyArray<string>
        readonly module?: string
        readonly deprecated?: boolean
      }
    >
  >
): Specs =>
  NodeSpec.fromObjectInfo(
    Record.map(given, ({ deprecated, gives = [], mayTake, module, named, takes }, name) => ({
      name,
      python_module: module,
      deprecated,
      input: { required: takes, optional: mayTake },
      output: gives,
      output_name: named
    }))
  )

const nodeOf = (specs: Specs, name: string) =>
  Option.getOrElse(Record.get(specs, name), () => assert.fail(`no class ${name}`))

// What follows an output of a class: the first, unless a number says which.
const after = (links: NodeLinks, specs: Specs, name: string, index = 0) => {
  const node = nodeOf(specs, name)
  const output = Option.getOrElse(Array.get(outputsOf(node), index), () => assert.fail(`no output ${index}`))
  return Array.map(takersOf(links, specs, node, output), ({ slot, spec }) => `${spec.classType}.${slot.name}`)
}

const before = (links: NodeLinks, specs: Specs, name: string, input: string) => {
  const node = nodeOf(specs, name)
  const slot = Option.getOrElse(
    Array.findFirst(socketsOf(node.inputs, "every"), (each) => each.name === input),
    () => assert.fail(`no input ${input}`)
  )
  return Array.map(giversOf(links, specs, node, slot), (fit) => `${fit.spec.classType}.${fit.slot.name}`)
}

const latent = { samples: ["LATENT"] }
const conditions = { positive: ["CONDITIONING"], negative: ["CONDITIONING"] }
const images = {
  images: [
    "COMFY_AUTOGROW_V3",
    { template: { input: { required: { image: ["IMAGE"] } }, prefix: "image", min: 2, max: 50 } }
  ]
}

// In each of these the class that has to come last is the first of the server's.
describe("takersOf", () => {
  it("puts what most workflows link to the output first, then what they link most to others", () => {
    const specs = classes({
      Never: { takes: latent },
      Other: { takes: latent },
      Upscale: { takes: latent },
      Save: { takes: latent },
      Decode: { takes: latent },
      Picture: { takes: { image: ["IMAGE"] } },
      Sampler: { gives: ["LATENT", "LATENT"] }
    })
    const links = {
      Sampler: { 0: { Decode: { samples: 5 }, Save: { samples: 2 } }, 1: { Other: { samples: 7 } } },
      Encode: { 0: { Upscale: { samples: 9 }, Save: { samples: 1 } } }
    }
    const rest = ["Upscale.samples", "Other.samples", "Never.samples"]
    assert.deepStrictEqual(after(links, specs, "Sampler"), ["Decode.samples", "Save.samples", ...rest])
    assert.strictEqual(after(links, specs, "Sampler", 1)[0], "Other.samples")
  })

  it("links to the input that most workflows link it to, and says how many do", () => {
    const specs = classes({ Sampler: { takes: conditions }, Zero: { gives: ["CONDITIONING"] } })
    const links = { Zero: { 0: { Sampler: { positive: 1, negative: 6 } } } }
    const node = nodeOf(specs, "Zero")
    assert.deepStrictEqual(
      Array.flatMap(outputsOf(node), (output) =>
        Array.map(takersOf(links, specs, node, output), ({ seen, slot }) => [slot.name, seen])
      ),
      [["negative", 6]]
    )
  })

  it("counts for an input of any type the links of this type alone", () => {
    const specs = classes({
      Never: { takes: latent },
      Preview: { takes: { source: ["*"] } },
      Save: { takes: latent },
      Encode: { gives: ["LATENT"] },
      Decode: { gives: ["IMAGE"] },
      Switch: { gives: ["*"] },
      Sampler: { gives: ["LATENT"] }
    })
    const links = {
      Decode: { 0: { Preview: { source: 9 } } },
      Encode: { 0: { Preview: { source: 1 }, Save: { samples: 2 } } },
      // What this gave is not known.
      Switch: { 0: { Preview: { source: 9 } } },
      // A class of a custom node that the server lacks.
      Gone: { 0: { Preview: { source: 9 } } }
    }
    assert.deepStrictEqual(after(links, specs, "Sampler"), ["Save.samples", "Preview.source", "Never.samples"])
  })

  it("goes by all links for an output of any type, since what it gives is not known", () => {
    const specs = classes({
      Never: { takes: latent },
      Preview: { takes: { source: ["*"] } },
      Decode: { takes: latent },
      Switch: { gives: ["*"] }
    })
    const links = { Sampler: { 0: { Decode: { samples: 4 } } }, Load: { 0: { Preview: { source: 2 } } } }
    assert.deepStrictEqual(after(links, specs, "Switch"), ["Decode.samples", "Preview.source", "Never.samples"])
  })

  it("puts the classes of the same custom node before others that no workflow links to it", () => {
    const own = "custom_nodes.Pack"
    const specs = classes({
      Anything: { takes: { any: ["*"] }, module: own },
      Common: { takes: latent },
      Sibling: { takes: latent, module: own },
      Sampler: { gives: ["LATENT"], module: own }
    })
    const links = { Encode: { 0: { Common: { samples: 9 } } } }
    assert.deepStrictEqual(after(links, specs, "Sampler"), ["Sibling.samples", "Common.samples", "Anything.any"])
    // Many of ComfyUI's own classes share a file and have little to do with each other.
    const builtin = Record.map(specs, (spec) => ({ ...spec, module: "nodes" }))
    assert.deepStrictEqual(after(links, builtin, "Sampler"), ["Common.samples", "Sibling.samples", "Anything.any"])
  })

  it("puts classes that no workflow links by their type, then by having no widget, then by the name", () => {
    const specs = classes({
      Any: { takes: { any: ["*"] } },
      Widget: { takes: { count: ["INT", {}] } },
      Other: { takes: { steps: ["INT", { forceInput: true }] } },
      Part: { takes: { count_of: ["INT", { forceInput: true }] } },
      Same: { takes: { count: ["INT", { forceInput: true }] } },
      Count: { gives: ["INT"], named: ["count"] }
    })
    assert.deepStrictEqual(after({}, specs, "Count"), [
      "Same.count",
      "Part.count_of",
      "Other.steps",
      "Widget.count",
      "Any.any"
    ])
  })

  it("links to the input whose name is the most alike, or else of the very type, or else with no widget", () => {
    const specs = classes({
      Encode: { gives: ["CONDITIONING", "CONDITIONING"], named: ["positive", "negative"] },
      Sampler: { takes: conditions },
      Guide: { takes: { base: ["CONDITIONING"], negative_too: ["CONDITIONING"] } },
      Count: { gives: ["INT"], named: ["count"] },
      Any: { takes: { any: ["*"], seed: ["INT", {}] } },
      Widget: { takes: { seed: ["INT", {}], number: ["INT", { forceInput: true }] } }
    })
    assert.sameMembers([...after({}, specs, "Encode", 0)], ["Sampler.positive", "Guide.base", "Any.any"])
    assert.sameMembers([...after({}, specs, "Encode", 1)], ["Sampler.negative", "Guide.negative_too", "Any.any"])
    assert.sameMembers([...after({}, specs, "Count")], ["Any.seed", "Widget.number"])
  })

  it("finds the inputs that another holds, and counts the copies of a list for the first", () => {
    const specs = classes({
      Load: { gives: ["IMAGE"], named: ["image"] },
      Resize: {
        takes: {
          how: [
            "COMFY_DYNAMICCOMBO_V3",
            {
              options: [
                { key: "size", inputs: { required: { width: ["INT", {}] } } },
                { key: "match", inputs: { required: { match: ["IMAGE"] } } }
              ]
            }
          ]
        }
      },
      Batch: { takes: images }
    })
    const links = { Load: { 0: { Batch: { "images.image0": 3 } } } }
    assert.deepStrictEqual(after(links, specs, "Load"), ["Batch.images.image0", "Resize.how.match"])
  })

  it("offers no deprecated class, and one whose class says not to link it like any with a widget", () => {
    const specs = classes({
      Old: { takes: latent, deprecated: true },
      Sealed: { takes: { samples: ["LATENT", { socketless: true }] } },
      Open: { takes: latent },
      Sampler: { gives: ["LATENT"] }
    })
    const links = { Sampler: { 0: { Old: { samples: 9 } } } }
    assert.deepStrictEqual(after(links, specs, "Sampler"), ["Open.samples", "Sealed.samples"])
  })

  it("reads each type of an output or input that has several", () => {
    const specs = classes({
      Number: { gives: ["FLOAT"] },
      Either: { takes: { number: ["FLOAT,INT"] } },
      Whole: { takes: { number: ["INT", {}] } },
      Blur: { gives: ["IMAGE,MASK"] },
      Save: { takes: { images: ["IMAGE"] } },
      Invert: { takes: { mask: ["MASK"] } },
      Sample: { takes: latent }
    })
    assert.deepStrictEqual(after({}, specs, "Number"), ["Either.number"])
    const links = { Blur: { 0: { Invert: { mask: 3 }, Save: { images: 2 } } } }
    assert.deepStrictEqual(after(links, specs, "Blur"), ["Invert.mask", "Save.images"])
  })

  it("gives an output of any type to every class, and one limited to some types to those that take them", () => {
    const specs = classes({
      Save: { takes: { images: ["IMAGE"] } },
      Decode: { takes: latent },
      Switch: { gives: ["*"] }
    })
    assert.sameMembers([...after({}, specs, "Switch")], ["Save.images", "Decode.samples"])
    const limited = Record.map(specs, (spec) => ({
      ...spec,
      outputs: Array.map(spec.outputs, (slot) => ({ ...slot, allowedTypes: ["IMAGE", "MASK"] }))
    }))
    assert.deepStrictEqual(after({}, limited, "Switch"), ["Save.images"])
    assert.deepStrictEqual(before({}, limited, "Decode", "samples"), [])
    assert.deepStrictEqual(before({}, limited, "Save", "images"), ["Switch.*"])
  })

  it("finds no class by the name of what every object has", () => {
    const specs = classes({ constructor: { gives: ["LATENT"] }, toString: { takes: latent } })
    const links = { Sampler: { 0: { valueOf: { samples: 2 } } } }
    assert.deepStrictEqual(after(links, specs, "constructor"), ["toString.samples"])
    assert.deepStrictEqual(before(links, specs, "toString", "samples"), ["constructor.LATENT"])
  })
})

describe("giversOf", () => {
  it("puts what most workflows link to the input first, then what they link most to others", () => {
    const specs = classes({
      Never: { gives: ["LATENT"] },
      Noise: { gives: ["LATENT"] },
      Encode: { gives: ["LATENT"] },
      Empty: { gives: ["LATENT"] },
      Load: { gives: ["IMAGE"] },
      Sampler: { takes: { ...latent, upscaled: ["LATENT"] } }
    })
    const links = {
      Empty: { 0: { Sampler: { samples: 5 } } },
      Encode: { 0: { Sampler: { samples: 2 }, Save: { samples: 9 } } },
      Noise: { 0: { Sampler: { upscaled: 4 } } }
    }
    const [empty, encode, noise, never] = ["Empty.LATENT", "Encode.LATENT", "Noise.LATENT", "Never.LATENT"]
    assert.deepStrictEqual(before(links, specs, "Sampler", "samples"), [empty, encode, noise, never])
    assert.deepStrictEqual(before(links, specs, "Sampler", "upscaled"), [noise, encode, empty, never])
  })

  it("offers for an input of any type what goes there, and not what goes to the node's others", () => {
    const specs = classes({
      Flag: { gives: ["BOOLEAN"] },
      Load: { gives: ["IMAGE"] },
      Switch: { takes: { on: ["BOOLEAN", {}], on_true: ["*"] } }
    })
    const links = { Flag: { 0: { Switch: { on: 87 } } }, Load: { 0: { Switch: { on_true: 3 } } } }
    assert.deepStrictEqual(before(links, specs, "Switch", "on_true"), ["Load.IMAGE", "Flag.BOOLEAN"])
    assert.deepStrictEqual(before(links, specs, "Switch", "on"), ["Flag.BOOLEAN"])
  })

  it("goes by all links for an input of any type, since what it takes is not known", () => {
    const specs = classes({
      Never: { gives: ["LATENT"] },
      Encode: { gives: ["LATENT"] },
      Load: { gives: ["IMAGE"] },
      Preview: { takes: { source: ["*"] } }
    })
    const links = { Load: { 0: { Save: { images: 9 } } }, Encode: { 0: { Sampler: { samples: 2 } } } }
    const order = ["Load.IMAGE", "Encode.LATENT", "Never.LATENT"]
    assert.deepStrictEqual(before(links, specs, "Preview", "source"), order)
  })

  it("offers nothing for an input that only holds others, or that is a choice of options", () => {
    const options = [{ key: "a", inputs: { required: { image: ["IMAGE"] } } }]
    const specs = classes({
      Any: { gives: ["*"] },
      Batch: { takes: { ...images, mode: ["COMFY_DYNAMICCOMBO_V3", { options }] } }
    })
    const node = nodeOf(specs, "Batch")
    assert.deepStrictEqual(
      Array.flatMap(node.inputs, (input) => giversOf({}, specs, node, input)),
      []
    )
    assert.deepStrictEqual(before({}, specs, "Batch", "mode.image"), ["Any.*"])
  })

  it("counts for an output of any type the links to inputs of this type alone", () => {
    const specs = classes({
      Never: { gives: ["LATENT"] },
      Switch: { gives: ["*"] },
      Encode: { gives: ["LATENT"] },
      Save: { takes: { images: ["IMAGE"] } },
      Preview: { takes: { source: ["*"] } },
      Decode: { takes: latent },
      Sampler: { takes: latent }
    })
    const links = {
      Switch: { 0: { Save: { images: 9 }, Preview: { source: 9 }, Decode: { samples: 1 }, Gone: { samples: 9 } } },
      Encode: { 0: { Decode: { samples: 2 } } }
    }
    const [encode, theSwitch, never] = ["Encode.LATENT", "Switch.*", "Never.LATENT"]
    assert.deepStrictEqual(before(links, specs, "Sampler", "samples"), [encode, theSwitch, never])
  })

  it("answers for every copy of a list as for the first", () => {
    const specs = classes({ Load: { gives: ["IMAGE"] }, Blur: { gives: ["IMAGE"] }, Batch: { takes: images } })
    const links = { Blur: { 0: { Batch: { "images.image0": 3 } } } }
    assert.deepStrictEqual(before(links, specs, "Batch", "images.image0"), ["Blur.IMAGE", "Load.IMAGE"])
    assert.deepStrictEqual(before(links, specs, "Batch", "images.image49"), ["Blur.IMAGE", "Load.IMAGE"])
  })

  it("links from the output of the same name, or else of the very type", () => {
    const specs = classes({
      Encode: { gives: ["CONDITIONING", "CONDITIONING"], named: ["positive", "negative"] },
      Any: { gives: ["*", "CONDITIONING"], named: ["any", "cond"] },
      Sampler: { takes: conditions }
    })
    assert.deepStrictEqual(before({}, specs, "Sampler", "positive"), ["Encode.positive", "Any.cond"])
    assert.deepStrictEqual(before({}, specs, "Sampler", "negative"), ["Encode.negative", "Any.cond"])
  })
})

describe("countedAs", () => {
  it("counts the copies of a list and the rows of a group as one, and leaves other names as they are", () => {
    const names = ["images.image12", "values.c", "loras.3.lora_name", "a.b1.c2", "clip_name2", "model.width"]
    const counted = Array.map(names, (name) => countedAs(name))
    assert.deepStrictEqual(counted, [
      "images.image0",
      "values.a",
      "loras.0.lora_name",
      "a.b0.c0",
      "clip_name2",
      "model.width"
    ])
  })
})

const namesIn = (raw: unknown, copies?: "every") =>
  Array.map(socketsOf([NodeSpec.inputSlot("it", raw, true)], copies), ({ name, required }) => [name, required])

// The sockets of a list that grows, of which `min` have to be there.
const grown = (min: number) =>
  namesIn([
    "COMFY_AUTOGROW_V3",
    { template: { input: { required: { image: ["IMAGE"] } }, names: ["first", "second"], min } }
  ])

describe("socketsOf", () => {
  it("gives an input itself, or those that it holds", () => {
    assert.deepStrictEqual(namesIn(["LATENT"]), [["it", true]])
    assert.deepStrictEqual(namesIn(["LATENT", { socketless: true }]), [["it", true]])
    const rows = { template: { required: { model: ["MODEL"] }, optional: { mask: ["MASK"] } }, min: 0, max: 3 }
    assert.deepStrictEqual(namesIn(["COMFY_DYNAMICGROUP_V3", rows]), [
      ["it.0.model", true],
      ["it.0.mask", false]
    ])
    // Of a choice of options, what they add.
    const options = [
      { key: "a", inputs: { required: { image: ["IMAGE"] } } },
      { key: "b", inputs: { optional: { mask: ["MASK"] } } }
    ]
    assert.deepStrictEqual(namesIn(["COMFY_DYNAMICCOMBO_V3", { options }]), [
      ["it.image", true],
      ["it.mask", false]
    ])
  })

  it("gives every copy of a list and every row of a group when asked to", () => {
    const list = { template: { input: { required: { image: ["IMAGE"] } }, prefix: "image", min: 1, max: 3 } }
    const copies = [
      ["it.image0", true],
      ["it.image1", false],
      ["it.image2", false]
    ]
    assert.deepStrictEqual(namesIn(["COMFY_AUTOGROW_V3", list], "every"), copies)
    const rows = { template: { required: { model: ["MODEL"] } }, min: 0, max: 2 }
    assert.deepStrictEqual(namesIn(["COMFY_DYNAMICGROUP_V3", rows], "every"), [
      ["it.0.model", true],
      ["it.1.model", true]
    ])
  })

  it("gives the first row of a group that has at least two", () => {
    const rows = { template: { required: { model: ["MODEL"] } }, min: 2, max: 4 }
    assert.deepStrictEqual(namesIn(["COMFY_DYNAMICGROUP_V3", rows]), [["it.0.model", true]])
  })

  it("gives an input whose options it cannot read, by the type that ComfyUI names", () => {
    assert.deepStrictEqual(namesIn(["IMAGE", { tooltip: 5 }]), [["it", true]])
    const specs = classes({ Load: { gives: ["IMAGE", "MASK"] }, Odd: { takes: { image: ["IMAGE", { tooltip: 5 }] } } })
    assert.deepStrictEqual(after({}, specs, "Load"), ["Odd.image"])
    assert.deepStrictEqual(after({}, specs, "Load", 1), [])
  })

  it("needs the first copy of a list that grows only when the list needs one", () => {
    assert.deepStrictEqual(grown(1), [["it.first", true]])
    assert.deepStrictEqual(grown(0), [["it.first", false]])
  })
})

const isAlone = (raw: unknown) => isSocket(NodeSpec.inputSlot("it", raw, true))

describe("isSocket", () => {
  it("tells an input with a widget, or whose class says not to link it, from one that only takes a link", () => {
    assert.isTrue(isAlone(["LATENT"]))
    assert.isTrue(isAlone(["INT", { forceInput: true }]))
    assert.isTrue(isAlone(["BOUNDING_BOX", { forceInput: true, socketless: true }]))
    assert.isFalse(isAlone(["INT", {}]))
    assert.isFalse(isAlone(["LATENT", { socketless: true }]))
    // The editor draws a widget for some types of its own, and for one that names it.
    assert.isFalse(isAlone(["WEBCAM", {}]))
    assert.isFalse(isAlone(["TRACKS", { widgetType: "TRACK_EDITOR" }]))
  })
})

describe("outputsOf", () => {
  it("numbers the outputs of a class", () => {
    const { Checkpoint } = classes({ Checkpoint: { gives: ["MODEL", "CLIP"] } })
    assert.deepStrictEqual(
      Array.map(Checkpoint === undefined ? [] : outputsOf(Checkpoint), ({ index, type }) => [index, type]),
      [
        [0, "MODEL"],
        [1, "CLIP"]
      ]
    )
  })
})
