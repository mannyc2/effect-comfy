import { Array } from "effect"
import { describe, expect, it } from "@effect/vitest"
import {
  alone,
  type Chain,
  depthsOf,
  goTo,
  openInputs,
  parse,
  pick,
  print,
  promptOf
} from "../../../src/tools/nodes/chain.ts"
import { templatesWith } from "../../../src/tools/nodes/finding.ts"

const decoded = pick(alone("KSampler"), { side: "outputs", key: "0", name: "VAEDecode", at: "samples" })
const loaded = pick(goTo(decoded, 0), { side: "inputs", key: "model", name: "CheckpointLoaderSimple", at: "0" })

describe("pick", () => {
  it("connects a node, and goes to it", () => {
    expect(decoded).toEqual({
      nodes: ["KSampler", "VAEDecode"],
      wires: [{ from: 0, output: 0, to: 1, key: "samples" }],
      at: 1
    })
    expect(loaded.at).toBe(2)
    expect(loaded.wires[1]).toEqual({ from: 2, output: 0, to: 0, key: "model" })
  })

  it("goes along a wire that is there already", () => {
    expect(pick(decoded, { side: "inputs", key: "samples", name: "KSampler", at: "0" })).toEqual({ ...decoded, at: 0 })
  })

  it("takes another output of a node that is there", () => {
    const vae = pick(goTo(loaded, 1), { side: "inputs", key: "vae", name: "CheckpointLoaderSimple", at: "2" })
    expect(vae.nodes).toHaveLength(3)
    expect(vae.at).toBe(2)
  })

  it("makes a new node where one would give the same to two inputs", () => {
    const one = pick(alone("KSampler"), { side: "inputs", key: "positive", name: "CLIPTextEncode", at: "0" })
    const two = pick(goTo(one, 0), { side: "inputs", key: "negative", name: "CLIPTextEncode", at: "0" })
    expect(two.nodes).toEqual(["KSampler", "CLIPTextEncode", "CLIPTextEncode"])
  })

  it("goes to a node whose input is free, and to a new one where it is taken", () => {
    const text = pick(goTo(loaded, 2), { side: "outputs", key: "1", name: "CLIPTextEncode", at: "clip" })
    const sampler = pick(text, { side: "outputs", key: "0", name: "KSampler", at: "positive" })
    expect(sampler.at).toBe(0)
    const other = pick(goTo(sampler, 3), { side: "outputs", key: "0", name: "VAEDecode", at: "samples" })
    expect(other.nodes).toHaveLength(5)
  })

  it("replaces what came to an input, with all that only led there", () => {
    const patched = pick(loaded, { side: "outputs", key: "0", name: "LoraLoaderModelOnly", at: "model" })
    expect(patched.nodes).toHaveLength(4)
    const changed = pick(goTo(loaded, 0), { side: "inputs", key: "model", name: "UNETLoader", at: "0" })
    expect(changed).toEqual({
      nodes: ["KSampler", "VAEDecode", "UNETLoader"],
      wires: [
        { from: 0, output: 0, to: 1, key: "samples" },
        { from: 2, output: 0, to: 0, key: "model" }
      ],
      at: 2
    })
  })

  it("doesn’t go round in a circle", () => {
    const one = pick(alone("ImageScale"), { side: "outputs", key: "0", name: "ImageBlur", at: "image" })
    const two = pick(one, { side: "outputs", key: "0", name: "ImageScale", at: "image" })
    expect(two.nodes).toEqual(["ImageScale", "ImageBlur", "ImageScale"])
  })
})

describe("an address", () => {
  it("holds the chain", () => {
    const address = print(loaded)
    expect(address).toEqual({ chain: "KSampler~VAEDecode~CheckpointLoaderSimple~0.0.1.samples~2.0.0.model", at: 2 })
    expect(parse("CheckpointLoaderSimple", address)).toEqual(loaded)
  })

  it("holds names with dots and spaces", () => {
    const chain: Chain = {
      nodes: ["EmptyAceStep1.5LatentAudio", "Epsilon Scaling"],
      wires: [{ from: 0, output: 0, to: 1, key: "values.a" }],
      at: 1
    }
    expect(parse("Epsilon Scaling", print(chain))).toEqual(chain)
  })

  it("has nothing of a way with one node", () => {
    expect(print(alone("KSampler"))).toEqual({})
    expect(parse("KSampler", {})).toEqual(alone("KSampler"))
  })

  it("starts anew where it leads to another class, or to no node", () => {
    expect(parse("SaveImage", print(loaded))).toEqual(alone("SaveImage"))
    expect(parse("KSampler", { chain: "KSampler~9.0.0.model", at: 4 })).toEqual(alone("KSampler"))
    expect(parse("KSampler", { chain: "KSampler~9.0.0.model" })).toEqual(alone("KSampler"))
  })
})

it("knows how far along each node is, also in a circle", () => {
  expect(depthsOf(loaded)).toEqual([1, 2, 0])
  expect(
    depthsOf({
      nodes: ["A", "B"],
      wires: [
        { from: 0, output: 0, to: 1, key: "x" },
        { from: 1, output: 0, to: 0, key: "x" }
      ]
    })
  ).toHaveLength(2)
})

const needs = (name: string) =>
  name === "KSampler"
    ? ([
        ["model", "MODEL"],
        ["positive", "CONDITIONING"]
      ] as const)
    : []

it("lists the inputs that still need a wire", () => {
  expect(openInputs(loaded, (each) => needs(each))).toEqual([
    { node: 0, name: "KSampler", key: "positive", type: "CONDITIONING" }
  ])
})

it("becomes a prompt, with a value where no wire comes", () => {
  expect(promptOf(decoded, (name) => (name === "KSampler" ? { steps: 20 } : {}))).toEqual({
    "1": { class_type: "KSampler", inputs: { steps: 20 } },
    "2": { class_type: "VAEDecode", inputs: { samples: ["1", 0] } }
  })
})

const wire = (from: number, output: number, to: number, key: string) => [from, output, to, key] as const

describe("templatesWith", () => {
  const classes = ["KSampler", "VAEDecode", "CLIPTextEncode", "CheckpointLoaderSimple"]

  const flows = {
    classes,
    flows: [
      { id: "one", title: "One", nodes: [0, 1, 2], wires: [wire(2, 0, 0, "positive"), wire(0, 0, 1, "samples")] },
      {
        id: "two",
        title: "Two",
        nodes: [2, 2, 0, 0, 1],
        wires: [
          wire(0, 0, 2, "positive"),
          wire(1, 0, 2, "negative"),
          wire(0, 0, 3, "positive"),
          wire(3, 0, 4, "samples")
        ]
      }
    ]
  }
  const found = (chain: Chain) => Array.map(templatesWith(chain, flows), ({ id }) => id)

  it("finds a class on its own", () => {
    expect(found(alone("KSampler"))).toEqual(["one", "two"])
    expect(found(alone("CheckpointLoaderSimple"))).toEqual([])
    expect(found(alone("NeverSeen"))).toEqual([])
  })

  it("finds nodes that are connected in the same way", () => {
    const text = pick(goTo(decoded, 0), { side: "inputs", key: "positive", name: "CLIPTextEncode", at: "0" })
    expect(found(text)).toEqual(["one", "two"])
    // In the second, the sampler that both texts go to is not the one that is decoded.
    expect(found(pick(goTo(text, 0), { side: "inputs", key: "negative", name: "CLIPTextEncode", at: "0" }))).toEqual([])
    const both = pick(alone("KSampler"), { side: "inputs", key: "positive", name: "CLIPTextEncode", at: "0" })
    expect(found(pick(goTo(both, 0), { side: "inputs", key: "negative", name: "CLIPTextEncode", at: "0" }))).toEqual([
      "two"
    ])
  })
})
