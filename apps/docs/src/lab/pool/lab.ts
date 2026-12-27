/** Three ComfyUI servers on a network of their own, and a program that draws on them through one client. */
import {
  Array,
  type Cause,
  Clock,
  Duration,
  Effect,
  HashMap,
  Layer,
  Option,
  Queue,
  Record,
  Ref,
  Schema,
  Stream
} from "effect"
import { FakeComfy } from "effect-comfy/testing"
import { ApiWorkflow } from "effect-comfy/workflow"
import * as Draw from "../../../samples/draw.ts"
import * as Fewest from "../../../samples/pool.ts"
import * as ByModel from "../../../samples/pool-by-model.ts"
import type { DidNotLoad } from "../../app/chunk.ts"
import { GaveUp, type Lab } from "../bench.ts"
import { saidIn } from "../messages.ts"
import * as Net from "../Network.ts"
import { type Machine, machines, type Order, orders, pace } from "./order.ts"
import { type Router, Seen } from "./Seen.ts"

const port = 8188
const hosts = Array.map(machines, ({ name }) => `${name}:${port}`)
const pools = { load: Fewest.Comfy, model: ByModel.Comfy }

const nodeOf = (workflow: ApiWorkflow.ApiWorkflow, type: string): string =>
  Option.match(
    Array.findFirst(Record.toEntries(workflow), ([, node]) => node.class_type === type),
    { onNone: () => "", onSome: ([id]) => id }
  )
const readNodes = Schema.decodeUnknownEffect(ApiWorkflow.ApiWorkflow)

/** One of the servers. Like ComfyUI, it keeps the last model it used in memory. */
const layerServer = Effect.fnUntraced(function* (
  { name, slow }: Machine,
  options: {
    /** The picture of each order. */
    readonly pictures: ReadonlyArray<Uint8Array>
    readonly onTake: (took: {
      readonly id: string
      readonly prompt: number
      readonly loads: boolean
    }) => Effect.Effect<void>
  }
) {
  const model = yield* Ref.make("")
  const takes = (milliseconds: number) => Duration.millis(milliseconds * slow)
  return FakeComfy.layerWith({
    onPrompt: ({ promptId, workflow: sent }) =>
      Effect.gen(function* () {
        const workflow = yield* Effect.orDie(readNodes(sent))
        const text = Option.flatMap(Record.get(workflow, nodeOf(workflow, "CLIPTextEncode")), ({ inputs }) =>
          Record.get(inputs, "text")
        )
        const asked = Option.flatMap(text, (words) => Array.findFirstWithIndex(orders, (order) => order.text === words))
        if (Option.isNone(asked)) {
          return FakeComfy.Outcome.cases.Succeed.make({})
        }
        const [order, prompt] = asked.value
        // It runs one after the other, so what it has in memory by then is the model of the one before.
        const loads = (yield* Ref.getAndSet(model, order.file)) !== order.file
        yield* options.onTake({ id: promptId, prompt, loads })
        const loader = nodeOf(workflow, "CheckpointLoaderSimple")
        const file = { filename: `${order.word}_00001_.png`, subfolder: "", type: "output" } as const
        return FakeComfy.Outcome.cases.Succeed.make({
          cached: loads ? [] : [loader],
          takes: { [loader]: takes(pace.loads), [nodeOf(workflow, "VAEDecode")]: takes(pace.saves) },
          progress: {
            [nodeOf(workflow, "KSampler")]: Array.makeBy(Draw.steps, (index) => ({
              value: index + 1,
              max: Draw.steps,
              takes: takes(pace.step)
            }))
          },
          outputs: { [nodeOf(workflow, "SaveImage")]: { images: [file] } },
          files: Array.map(Option.toArray(Array.get(options.pictures, prompt)), (bytes) => ({ file, bytes }))
        })
      })
  }).pipe(Layer.provide(Net.layerServer(port, name)))
})

/** The page has built some of the same layers for itself, over the real network. */
const apart = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
  Effect.provideService(Layer.build(layer), Layer.CurrentMemoMap, Layer.makeMemoMapUnsafe())

export const make = (bytes: (order: Order) => Effect.Effect<Uint8Array, DidNotLoad>) =>
  Effect.gen(function* () {
    const pictures = yield* Effect.forEach(orders, (order) => bytes(order), { concurrency: orders.length })
    const clock = yield* Clock.Clock
    const seen = yield* Queue.unbounded<Seen, GaveUp | Cause.Done>()
    const prompts = yield* Ref.make(HashMap.empty<string, number>())
    let start = clock.currentTimeMillisUnsafe()
    const now = () => clock.currentTimeMillisUnsafe() - start
    const tell = (each: Seen): void => void Queue.offerUnsafe(seen, each)

    const network = yield* apart(Net.layer())
    const { plug, pull, traffic } = yield* Effect.provide(Net.Network, network)
    yield* Effect.forEach(machines, (machine, server) =>
      layerServer(machine, {
        pictures,
        onTake: ({ id, loads, prompt }) =>
          Effect.map(
            Ref.update(prompts, (all) => HashMap.set(all, id, prompt)),
            () => tell(Seen.cases.Took.make({ at: now(), prompt, server, loads }))
          )
      }).pipe(
        Effect.flatMap((one) => apart(one)),
        Effect.provide(network)
      )
    )

    /** What a server says over the socket, whether anyone hears it or not. */
    const note = Effect.fnUntraced(function* (text: string, server: number) {
      const at = now()
      const said = saidIn(text)
      if (Option.isNone(said)) {
        return
      }
      const prompt = HashMap.get(yield* Ref.get(prompts), said.value.promptId)
      if (Option.isNone(prompt)) {
        return
      }
      const about = { at, prompt: prompt.value, server }
      switch (said.value.kind) {
        case "starts":
          tell(Seen.cases.Started.make(about))
          break
        case "step":
          tell(Seen.cases.Stepped.make({ ...about, step: said.value.step }))
          break
        case "done":
          tell(Seen.cases.Finished.make(about))
          break
        case "node":
          break
      }
    })

    const watch = traffic.pipe(
      Stream.runForEach(({ traffic: each }) => {
        const server = Array.findFirstIndex(hosts, (host) => host === each.host)
        if (Option.isNone(server)) {
          return Effect.void
        }
        const about = () => ({ at: now(), server: server.value })
        return Net.Traffic.match(each, {
          Requested: () => Effect.void,
          Answered: () => Effect.void,
          Failed: () => Effect.sync(() => tell(Seen.cases.Missed.make(about()))),
          Connected: () => Effect.sync(() => tell(Seen.cases.Reached.make(about()))),
          Heard: ({ text }) => note(text, server.value),
          Lost: ({ text }) => note(text, server.value),
          Dropped: () => Effect.sync(() => tell(Seen.cases.Missed.make(about()))),
          Pulled: () => Effect.sync(() => tell(Seen.cases.Pulled.make(about()))),
          Plugged: () => Effect.sync(() => tell(Seen.cases.Plugged.make(about())))
        })
      })
    )

    const draw = (router: Router) =>
      Effect.gen(function* () {
        const pool = yield* apart(pools[router])
        yield* Effect.forEach(
          Draw.prompts,
          (each, prompt) =>
            Effect.gen(function* () {
              tell(Seen.cases.Asked.make({ at: now(), prompt }))
              yield* Draw.draw(each)
              tell(Seen.cases.Got.make({ at: now(), prompt }))
            }),
          { concurrency: 6, discard: true }
        ).pipe(Effect.provide(pool))
      }).pipe(
        Effect.provide(network),
        Effect.mapError(({ message }) => new GaveUp({ reason: message }))
      )

    return {
      run: (router) =>
        Stream.unwrap(
          Effect.gen(function* () {
            start = clock.currentTimeMillisUnsafe()
            yield* Effect.forkScoped(watch, { startImmediately: true })
            yield* Effect.forkScoped(Queue.into(draw(router), seen))
            return Stream.fromQueue(seen)
          })
        ),
      move: (server, isIn) =>
        Option.match(Array.get(hosts, server), {
          onNone: () => Effect.void,
          onSome: (host) => (isIn ? plug(host) : pull(host))
        })
    } satisfies Lab<Router, Seen>
  })
