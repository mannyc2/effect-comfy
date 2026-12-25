import { assert, describe, it } from "@effect/vitest"
import { Array, String } from "effect"
import type { Giver, Platform } from "../../src/reference/Data.ts"
import { codeOf } from "../../src/reference/layers/code.ts"
import { type Givers, needed, planOf, type Question, replaced } from "../../src/reference/layers/plan.ts"

const giver = (name: string, gives: ReadonlyArray<string>, more: Partial<Giver> = {}): Giver => ({
  to: `/reference/client/${String.replace(name, ".", "#")}`,
  name,
  from: "effect-comfy",
  says: [],
  gives,
  needs: [],
  fails: [],
  ...more
})

const givers = [
  giver("Client.layer", ["Client"], { needs: ["Http", "Socket"], args: `{ url: "http://127.0.0.1:8188" }` }),
  giver("Client.layerRemote", ["Client"], { needs: ["Socket"] }),
  // It puts something around the one that is there.
  giver("Client.layerTraced", ["Client"], { needs: ["Client"] }),
  giver("Http.layerNode", ["Http"], { on: ["node"] }),
  giver("Http.layerFetch", ["Http"]),
  giver("Socket.layer", ["Socket"]),
  giver("Store.layer", ["Store"], { needs: ["Client"] }),
  // Only for a platform that has it.
  giver("Files.layer", ["Files"], { on: ["node", "bun"] })
]

const data: Givers = {
  givers,
  services: Array.map(["Client", "Http", "Socket", "Store", "Files"], (name) => ({
    to: name,
    name,
    from: "effect-comfy",
    says: [],
    isOwn: true,
    by: Array.flatMap(givers, (each) => (each.gives.includes(name) ? [each.name] : []))
  }))
}

const ask = (needs: ReadonlyArray<string>, on: Platform = "node", chosen: ReadonlyArray<string> = []): Question => ({
  needs,
  on,
  chosen
})

const namesOf = (question: Question) => Array.map(planOf(data, question).steps, ({ giver: { name } }) => name)

describe("a plan", () => {
  it("has the usual layer for each service, and for all that those need", () => {
    const { links, open, steps } = planOf(data, ask(["Client"]))
    assert.deepStrictEqual(
      Array.map(steps, ({ depth, giver: { name } }) => [name, depth]),
      [
        ["Client.layer", 1],
        ["Http.layerNode", 2],
        ["Socket.layer", 2]
      ]
    )
    assert.deepStrictEqual(
      Array.map(links, ({ from, to }) => [from, to]),
      [
        ["Client.layer", undefined],
        ["Http.layerNode", "Client.layer"],
        ["Socket.layer", "Client.layer"]
      ]
    )
    assert.deepStrictEqual(open, [])
  })

  it("has only what runs on the platform", () => {
    assert.deepStrictEqual(namesOf(ask(["Client"], "browser")), ["Client.layer", "Http.layerFetch", "Socket.layer"])
    const { open } = planOf(data, ask(["Files"], "browser"))
    assert.deepStrictEqual(open, [{ service: "Files", by: undefined }])
  })

  it("has a layer once, for all that need it", () => {
    const { links, steps } = planOf(data, ask(["Store", "Client"]))
    assert.lengthOf(
      Array.filter(steps, ({ giver: { name } }) => name === "Client.layer"),
      1
    )
    assert.deepStrictEqual(
      Array.flatMap(links, ({ from, to }) => (from === "Client.layer" ? [to] : [])),
      ["Store.layer", undefined]
    )
  })

  it("has the layer that was chosen, and what that needs", () => {
    assert.deepStrictEqual(namesOf(ask(["Client"], "node", ["Client.layerRemote"])), [
      "Client.layerRemote",
      "Socket.layer"
    ])
  })

  it("ends where a layer needs what it gives itself", () => {
    assert.deepStrictEqual(namesOf(ask(["Client"], "node", ["Client.layerTraced"])), [
      "Client.layerTraced",
      "Client.layer",
      "Http.layerNode",
      "Socket.layer"
    ])
  })
})

describe("a choice", () => {
  it("takes the place of the layer before", () => {
    const { chosen } = replaced(data, ask(["Client"]), { name: "Client.layer", by: "Client.layerRemote" })
    assert.deepStrictEqual(chosen, ["Client.layerRemote"])
  })

  it("goes around it when it only adds something", () => {
    const question = replaced(data, ask(["Client"]), { name: "Client.layer", by: "Client.layerTraced" })
    assert.deepStrictEqual(namesOf(question).slice(0, 2), ["Client.layerTraced", "Client.layer"])
  })

  it("is not kept when it is what comes anyway", () => {
    assert.deepStrictEqual(needed(data, ask(["Client"], "node", ["Client.layer", "Socket.layer"])).chosen, [])
  })
})

describe("the code of a plan", () => {
  it("provides what the layers need, and runs a program with them", () => {
    const { lines, source } = codeOf(planOf(data, ask(["Client"])), "node")
    assert.strictEqual(
      source,
      `import { NodeRuntime } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { Client, Http, Socket } from "effect-comfy"

const layer = Client.layer({ url: "http://127.0.0.1:8188" }).pipe(
  Layer.provide([Http.layerNode, Socket.layer])
)

program.pipe(Effect.provide(layer), NodeRuntime.runMain)`
    )
    const links = Array.flatMap(Array.flatten(lines), ({ text, to }) => (to === undefined ? [] : [[text, to]]))
    assert.deepStrictEqual(links[0], ["layer", "/reference/client/Client#layer"])
  })

  it("keeps a layer that the program needs as well", () => {
    const { source } = codeOf(planOf(data, ask(["Store", "Client"], "bun")), "bun")
    assert.include(
      source,
      `const layer = Store.layer.pipe(
  Layer.provideMerge(
    Client.layer({ url: "http://127.0.0.1:8188" })
  ),
  Layer.provide([Http.layerFetch, Socket.layer])
)`
    )
    assert.include(source, "BunRuntime.runMain")
  })

  it("is only the layer where that needs nothing", () => {
    const { source } = codeOf(planOf(data, ask(["Socket"], "browser")), "browser")
    assert.include(source, "const layer = Socket.layer\n")
    assert.notInclude(source, "Layer,")
    assert.include(source, "Effect.runFork")
  })
})
