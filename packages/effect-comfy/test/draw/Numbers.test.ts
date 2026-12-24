/**
 * How the editor shows a number: its decimals, its range and whether it is on a
 * slider. What each case gives is what ComfyUI 0.48's editor showed for it.
 */
import { WorkflowView } from "../../src/draw/index.ts"
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option } from "effect"
import { nodeOf, specsOf, viewOf } from "./samples.ts"

const { $is, Number: plain, Slider } = WorkflowView.WidgetKind

// What the first widget of a node is.
const firstOf = Effect.fnUntraced(function* (file: unknown, classes: ReturnType<typeof specsOf>) {
  const { widgets } = yield* nodeOf(yield* viewOf(file, classes), "1")
  return Option.getOrThrow(Array.head(widgets)).kind
})

// A number that a class asks for in this way.
const asked = (type: "INT" | "FLOAT", settings: object, value: unknown = 0) =>
  firstOf(
    { nodes: [{ id: 1, type: "Dial", widgets_values: [value] }] },
    specsOf({ Dial: { name: "Dial", input: { required: { amount: [type, settings] } }, output: [] } })
  )

// ComfyUI's own classes for one number.
const primitives = specsOf({
  PrimitiveInt: {
    name: "PrimitiveInt",
    input: { required: { value: ["INT", { min: -9007199254740991, max: 9007199254740991 }] } },
    output: ["INT"]
  },
  PrimitiveFloat: {
    name: "PrimitiveFloat",
    input: { required: { value: ["FLOAT", { min: -9007199254740991, max: 9007199254740991, step: 0.1 }] } },
    output: ["FLOAT"]
  }
})

// The number of one of them that has these properties, on its own node and on
// that of a subgraph it is in.
const primitive = Effect.fnUntraced(function* (type: string, properties: unknown, value: unknown) {
  const node = { id: 1, type, properties, widgets_values: [value] }
  const inner = { ...node, inputs: [{ name: "value", type: "FLOAT", widget: { name: "value" }, link: 1 }] }
  const subgraph = {
    id: "inside",
    name: "Inside",
    inputs: [{ name: "amount", type: "FLOAT" }],
    nodes: [inner],
    links: [{ id: 1, origin_id: -10, origin_slot: 0, target_id: 1, target_slot: 0, type: "FLOAT" }]
  }
  return {
    own: yield* firstOf({ nodes: [node] }, primitives),
    outside: yield* firstOf({ nodes: [{ id: 1, type: "inside" }], definitions: { subgraphs: [subgraph] } }, primitives)
  }
})

const placesOf = (kind: WorkflowView.WidgetKind) => ($is("Number")(kind) || $is("Slider")(kind) ? kind.places : -1)

describe("a number", () => {
  it.effect("has the decimals that the step of its class asks for", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<readonly [type: "INT" | "FLOAT", settings: object, places: number]> = [
        ["INT", { step: 8 }, 0],
        ["FLOAT", {}, 1],
        ["FLOAT", { step: 1 }, 0],
        ["FLOAT", { step: 0.25 }, 1],
        ["FLOAT", { step: 0.01 }, 2],
        // A step that no number can take is as good as none.
        ["FLOAT", { step: 0 }, 1],
        ["FLOAT", { step: -0.1 }, 1],
        ["FLOAT", { step: 1e-150 }, 20]
      ]
      for (const [type, settings, places] of cases) {
        assert.strictEqual(placesOf(yield* asked(type, settings)), places, `${type}, ${places} decimals`)
      }
    })
  )

  it.effect("is at an end of its range or not, and part of the way along one of fewer than a thousand steps", () =>
    Effect.gen(function* () {
      const some = { places: 2, lowest: false, highest: false }
      assert.deepStrictEqual(
        yield* asked("FLOAT", { min: 0, max: 1, step: 0.01 }, 0.25),
        plain({ ...some, value: 0.25, share: Option.some(0.25) })
      )
      assert.deepStrictEqual(
        yield* asked("FLOAT", { min: 0, max: 10, step: 0.01 }, 0),
        plain({ ...some, value: 0, lowest: true, share: Option.none() })
      )
      const whole = { places: 0, lowest: false, highest: true, share: Option.some(1) }
      assert.deepStrictEqual(yield* asked("INT", { min: 0, max: 999 }, 999), plain({ ...whole, value: 999 }))
      // One over the top stays as it was saved.
      assert.deepStrictEqual(yield* asked("INT", { min: 0, max: 999 }, 1200), plain({ ...whole, value: 1200 }))
    })
  )

  it.effect("can be a text that was saved in its place", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* asked("FLOAT", { step: 0.01 }, "half"),
        plain({ value: "half", places: 2, lowest: false, highest: false, share: Option.none() })
      )
    })
  )

  it.effect("is on a slider when its class asks for that, a decimal one with the colors it gives", () =>
    Effect.gen(function* () {
      const range = { min: 0, max: 4, step: 0.5 }
      const at = { value: 1, share: 0.25 }
      const stops = [
        { offset: 0, color: [255, 0, 0] },
        { offset: 1, color: [0, 0, 255] }
      ] as const
      assert.deepStrictEqual(
        yield* asked("FLOAT", { ...range, display: "slider" }, 1),
        Slider({ ...at, places: 1, stops: [] })
      )
      assert.deepStrictEqual(
        yield* asked("FLOAT", { ...range, display: "gradientslider", gradient_stops: stops }, 1),
        Slider({ ...at, places: 1, stops })
      )
      const greys = [
        { offset: 0, color: [0, 0, 0] },
        { offset: 1, color: [255, 255, 255] }
      ] as const
      assert.deepStrictEqual(
        yield* asked("FLOAT", { ...range, display: "gradientslider", gradient_stops: [stops[0]] }, 1),
        Slider({ ...at, places: 1, stops: greys })
      )
      assert.deepStrictEqual(
        yield* asked("INT", { ...range, step: 1, display: "slider" }, 1),
        Slider({ ...at, places: 0, stops: [] })
      )
      assert.isTrue($is("Number")(yield* asked("INT", { ...range, step: 1, display: "gradientslider" }, 1)))
      assert.isTrue($is("Number")(yield* asked("FLOAT", { ...range, display: "knob" }, 1)))
    })
  )
})

describe("the number of a PrimitiveFloat or a PrimitiveInt", () => {
  it.effect("has the range and the decimals that its node gives it", () =>
    Effect.gen(function* () {
      const { outside, own } = yield* primitive("PrimitiveFloat", { min: 0, max: 10, step: 5, precision: 3 }, 2.5)
      const number = plain({ value: 2.5, places: 3, lowest: false, highest: false, share: Option.some(0.25) })
      assert.deepStrictEqual([own, outside], [number, number])
      const whole = yield* primitive("PrimitiveInt", { min: 0, max: 10, precision: 3 }, 10)
      assert.deepStrictEqual(
        whole.own,
        plain({ value: 10, places: 0, lowest: false, highest: true, share: Option.some(1) })
      )
    })
  )

  it.effect("has no range without them, whatever its class says, and the decimals of its class", () =>
    Effect.gen(function* () {
      const free = { lowest: false, highest: false, share: Option.none() }
      for (const properties of [undefined, {}, { min: "0", max: null, precision: "3" }]) {
        const { own } = yield* primitive("PrimitiveFloat", properties, 1e300)
        assert.deepStrictEqual(own, plain({ ...free, value: 1e300, places: 1 }))
      }
      const { own } = yield* primitive("PrimitiveInt", undefined, -9007199254740991)
      assert.deepStrictEqual(own, plain({ ...free, value: -9007199254740991, places: 0 }))
    })
  )

  it.effect("has a whole number of decimals, of which a number can show twenty", () =>
    Effect.gen(function* () {
      for (const [precision, places] of [
        [2.9, 2],
        [-1, 0],
        [1000, 20]
      ] as const) {
        assert.strictEqual(placesOf((yield* primitive("PrimitiveFloat", { precision }, 1)).own), places)
      }
    })
  )

  it.effect("is on the slider that its node asks for only where a subgraph's node shows it", () =>
    Effect.gen(function* () {
      const stops = [
        { offset: 0, color: [0, 0, 0] },
        { offset: 1, color: [9, 9, 9] }
      ] as const
      const dial = { min: 0, max: 100, display: "gradientslider", gradient_stops: stops }
      const { outside, own } = yield* primitive("PrimitiveFloat", dial, 25)
      assert.deepStrictEqual(outside, Slider({ value: 25, places: 1, share: 0.25, stops }))
      assert.deepStrictEqual(own, plain({ value: 25, places: 1, lowest: false, highest: false, share: Option.none() }))
      const open = yield* primitive("PrimitiveFloat", { display: "slider" }, 25)
      assert.deepStrictEqual(open.outside, Slider({ value: 25, places: 1, share: 0, stops: [] }))
      assert.isTrue($is("Number")((yield* primitive("PrimitiveInt", { ...dial, display: "slider" }, 25)).outside))
    })
  )
})
