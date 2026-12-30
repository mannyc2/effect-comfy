/**
 * Programs with two ComfyUIs, where each client, host and uploader is for its
 * own one, and programs with two users of one ComfyUI, which share what it has
 * once. Effect builds a layer once in a program, whatever that is over.
 */
import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Fiber, Latch, Layer, Option, Queue, Record, Redacted, Stream } from "effect"
import { ClusterControl } from "../src/host/index.ts"
import { ComfyClient, ComfyConnection, ComfyHost, ComfySchema, ComfyUploads } from "../src/index.ts"
import { ComfyBackends, ComfyPool } from "../src/pool/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode, fakeComfyNodeWith, hostThrough } from "./FakeComfyNode.ts"
import { bearer, openHost, serve } from "./hosts.ts"
import { first, passesAfter, through } from "./network.ts"
import { program } from "./program.ts"
import { inBackground, postedIds, subscribed, workflow } from "./runs.ts"

type Build = Effect.Success<typeof program>["build"]

/** The connection to a ComfyUI called `name`, and not the router and the server of that fake. */
const called = (name: string) =>
  Layer.effect(ComfyConnection.ComfyConnection, Effect.service(ComfyConnection.ComfyConnection)).pipe(
    Layer.provide(fakeComfyNodeWith({ features: { name } }))
  )

/** What the ComfyUI is called that a client's calls reach. */
const reachedBy = (context: Context.Context<ComfyClient.ComfyClient>) =>
  Effect.map(Context.get(context, ComfyClient.ComfyClient)("GetFeatures"), (features) => features["name"])

/** What is over the ComfyUI called `name`, and the name of the one it reaches. */
const users = {
  "a client": (build: Build, name: string) =>
    build(ComfyClient.layerFromConnection.pipe(Layer.provide(called(name)))).pipe(
      Effect.flatMap((context) => reachedBy(context)),
      Effect.orDie
    ),
  "a host beside the program's own client": (build: Build, name: string) =>
    Effect.gen(function* () {
      const connection = called(name)
      yield* build(ComfyClient.layerFromConnection.pipe(Layer.provide(connection)))
      const url = yield* Effect.provide(FakeComfy.hostUrl, yield* build(hostThrough(connection)))
      const caller = ComfyClient.layerRemote({ url, token: FakeComfy.token })
      return yield* reachedBy(yield* build(caller.pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))))
    }).pipe(Effect.orDie),
  uploads: (build: Build, name: string) =>
    Effect.gen(function* () {
      const context = yield* build(
        ComfyUploads.layer.pipe(Layer.provideMerge(FakeComfy.layerClientWith({ features: { name } })))
      )
      yield* Context.get(context, ComfyUploads.ComfyUploads).upload(FakeComfy.imageBytes)
      const uploads = yield* Context.get(context, FakeComfy.Fake).uploads
      return Array.isReadonlyArrayNonEmpty(uploads) ? name : "another"
    }).pipe(Effect.orDie),
  "a pool's client": (build: Build, name: string) =>
    build(
      ComfyPool.layerComfyClient().pipe(Layer.provide(ComfyBackends.layerFromConnection()), Layer.provide(called(name)))
    ).pipe(
      Effect.flatMap((context) => reachedBy(context)),
      Effect.orDie
    ),
  "a pool's control": (build: Build, name: string) =>
    build(
      ClusterControl.layer.pipe(
        Layer.provide(ComfyBackends.layerFromConnection({ id: name })),
        Layer.provide(called(name))
      )
    ).pipe(
      Effect.flatMap((context) => Context.get(context, ClusterControl.ClusterControl)("ListBackends")),
      Effect.map((backends) => backends[0]?.id),
      Effect.orDie
    )
}

/** A host of the ComfyUI called `name`, at paths and with a token of its own. */
const hostOf = (name: string) =>
  ComfyHost.layer({
    token: Redacted.make(name),
    path: `/${name}/rpc`,
    imagesPath: `/${name}/images`,
    previewsPath: `/${name}/previews`,
    cookieName: name
  }).pipe(Layer.provide(called(name)))

layer(FakeComfyNode)("Two ComfyUIs in one program", (test) => {
  test.effect.each(Record.keys(users))("are told apart by %s", (user) =>
    Effect.gen(function* () {
      const { build } = yield* program
      const reached = yield* Effect.forEach(["fast", "big"], (name) => users[user](build, name))
      assert.deepStrictEqual(reached, ["fast", "big"])
    }).pipe(Effect.scoped)
  )

  test.effect("are served on one server by a host each, with a token each", () =>
    Effect.gen(function* () {
      const server = yield* serve(Layer.merge(hostOf("fast"), hostOf("big")))
      const names = yield* Effect.forEach(["fast", "big"], (name) =>
        Effect.gen(function* () {
          const comfy = yield* server.client({ token: Redacted.make(name) }, `/${name}/rpc`)
          yield* comfy("UploadImage", { image: FakeComfy.imageBytes, filename: `${name}.png` })
          return (yield* comfy("GetFeatures"))["name"]
        })
      )
      assert.deepStrictEqual(names, ["fast", "big"])
      const statuses = yield* Effect.forEach(["fast.png", "big.png"], (file) =>
        Effect.map(
          server.send("GET", `/big/images/${file}?type=input`, bearer(Redacted.make("big"))),
          ({ status }) => status
        )
      )
      assert.deepStrictEqual(statuses, [404, 200])
    }).pipe(Effect.scoped)
  )
})

type Connection = ComfyConnection.ComfyConnection["Service"]

const clientOver = <E>(
  connection: Connection,
  clients: Layer.Layer<ComfyClient.ComfyClient, E, ComfyConnection.ComfyConnection>
) =>
  Effect.map(
    Layer.build(clients.pipe(Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection)))),
    (context) => Context.get(context, ComfyClient.ComfyClient)
  )

/** The program's own client, and what else calls ComfyUI over the same connection. */
const pairs = {
  "another client": (connection: Connection) =>
    Effect.all({
      own: clientOver(connection, ComfyClient.layerFromConnection),
      other: clientOver(connection, ComfyClient.layerFromConnection)
    }),
  "a caller of the host": (connection: Connection) =>
    Effect.flatMap(openHost({}, { connection }), ({ client, own }) =>
      Effect.map(client(), (other) => ({ own, other }))
    ),
  "a pool": (connection: Connection) =>
    Effect.all({
      own: clientOver(connection, ComfyClient.layerFromConnection),
      other: clientOver(
        connection,
        ComfyPool.layerComfyClient().pipe(Layer.provide(ComfyBackends.layerFromConnection()))
      )
    })
}
const others = Record.keys(pairs)

/** Asks for something small: once that is answered, the calls before it have reached ComfyUI. */
const settle = (comfy: ComfyClient.ComfyClient["Service"]) => comfy("GetFeatures")

layer(FakeComfyNode, { buildPerTest: true })("A client and what shares its connection", (test) => {
  test.effect.each(others)("queue a prompt id once that both send at once: %s", (kind) =>
    Effect.gen(function* () {
      const arrived = yield* Latch.make()
      const goOn = yield* Latch.make()
      const { connection } = yield* through(first("/api/prompt", passesAfter(Effect.andThen(arrived.open, goOn.await))))
      const { other, own } = yield* pairs[kind](connection)
      const promptId = yield* ComfySchema.randomPromptId
      const prompt = { workflow: workflow("KSampler"), promptId }
      const theirs = yield* Effect.forkScoped(other("QueuePrompt", prompt))
      yield* arrived.await
      const ours = yield* Effect.forkScoped(own("QueuePrompt", prompt), { startImmediately: true })
      // Another one takes as many requests: once ComfyUI has that, it would have ours too.
      const another = yield* ComfySchema.randomPromptId
      yield* own("QueuePrompt", { workflow: workflow("KSampler"), promptId: another })
      yield* goOn.open
      yield* Fiber.joinAll([theirs, ours])
      assert.deepStrictEqual(yield* postedIds, [another, promptId])
    }).pipe(Effect.scoped)
  )

  test.effect.each(
    Array.cartesian(others, [
      ["own", "other"],
      ["other", "own"]
    ] as const)
  )("hear ComfyUI's log until both have stopped: %s, %s", ([kind, [leaves, stays]]) =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const clients = yield* pairs[kind](connection)
      yield* fake.log("written before\n")
      const leaving = yield* Effect.forkScoped(Stream.runDrain(clients[leaves]("SubscribeLogs", {})))
      yield* subscribed([connection.clientId])
      yield* Effect.scoped(
        Effect.gen(function* () {
          // It has the subscription once it has read what ComfyUI wrote before.
          yield* Queue.take(yield* inBackground(clients[stays]("SubscribeLogs", { backlog: true })))
          yield* Fiber.interrupt(leaving)
          yield* settle(clients[leaves])
          assert.deepStrictEqual(yield* Stream.runHead(fake.logSubscribers), Option.some([connection.clientId]))
        })
      )
      assert.deepStrictEqual(yield* subscribed([]), Option.some([]))
    }).pipe(Effect.scoped)
  )
})
