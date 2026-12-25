import { expectTypeOf, it } from "@effect/vitest"
import type { Effect, Layer } from "effect"
import type { ComfyClient, ComfyConnection } from "../../src/index.ts"
import { Graph } from "../../src/graph/index.ts"
import type { NodeSession } from "../../src/session/index.ts"
import { Add, Describe, Loader, Odd, Paint, Sample, Save } from "./FakeBridge.ts"

declare const session: NodeSession.NodeSession["Service"]
declare const model: NodeSession.Held<"MODEL">
declare const image: NodeSession.Held<"IMAGE">
declare const layer: ReturnType<typeof NodeSession.layer>

// Only their types are read: none of these runs.
const asked = () => ({
  one: session.run(Add({ a: 1 })),
  several: session.run(Describe({ image })),
  output: session.run(Loader({ name: "a.safetensors" }).CLIP),
  record: session.run({ sum: Add({ a: 1 }), clip: Loader({ name: "a.safetensors" }).CLIP, saved: Save({ image }) }),
  unchecked: session.run(Graph.unchecked("Other").output(0)),
  held: session.hold(Describe({ image })),
  number: session.hold(Add({ a: 1 })),
  report: session.report({ saved: Save({ image }), other: Graph.unchecked("Other") })
})

type Given<K extends keyof ReturnType<typeof asked>> = Effect.Success<ReturnType<typeof asked>[K]>

it("gives numbers and texts as they are, and a reference to the rest", () => {
  expectTypeOf<Given<"one">>().toEqualTypeOf<number>()
  expectTypeOf<Given<"several">["width"]>().toEqualTypeOf<number>()
  expectTypeOf<Given<"several">["caption"]>().toEqualTypeOf<string>()
  expectTypeOf<Given<"several">["is_wide"]>().toEqualTypeOf<boolean>()
  expectTypeOf<Given<"several">["image"]>().toEqualTypeOf<NodeSession.Held<"IMAGE">>()
  expectTypeOf<Given<"several">[1]>().toEqualTypeOf<number>()
  expectTypeOf<Given<"several">[4]>().toEqualTypeOf<NodeSession.Held<"IMAGE">>()
  expectTypeOf<Given<"output">>().toEqualTypeOf<NodeSession.Held<"CLIP">>()
  expectTypeOf<Given<"record">["sum"]>().toEqualTypeOf<number>()
  expectTypeOf<Given<"record">["clip"]>().toEqualTypeOf<NodeSession.Held<"CLIP">>()
  expectTypeOf<Given<"unchecked">>().toEqualTypeOf<NodeSession.Held<never>>()
})

it("holds everything when asked", () => {
  expectTypeOf<Given<"held">["width"]>().toEqualTypeOf<NodeSession.Held<"INT">>()
  expectTypeOf<Given<"number">>().toEqualTypeOf<NodeSession.Held<"INT">>()
  expectTypeOf<keyof Given<"report">>().toEqualTypeOf<"other" | "saved">()
})

it("needs a connection to one ComfyUI, which no host or pool gives", () => {
  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<ComfyConnection.ComfyConnection>()
  expectTypeOf<Layer.Success<ReturnType<typeof ComfyClient.layerRemote>>>().toEqualTypeOf<ComfyClient.ComfyClient>()
})

const refused = () => [
  // @ts-expect-error an IMAGE is no MODEL
  Sample({ model: image }),
  // @ts-expect-error a MODEL is no number
  Paint({ width: model }),
  // @ts-expect-error a text is no number
  Odd({ gives: 1 }),
  // @ts-expect-error nothing says which outputs the class has
  session.run(Graph.unchecked("Other")),
  // @ts-expect-error a MODEL is no picture
  session.pictures(model),
  // @ts-expect-error a number is not held
  session.inspect(3)
]

it("refuses a value of another type, as a workflow does", () => {
  expectTypeOf<ReturnType<typeof refused>>().toBeArray()
})
