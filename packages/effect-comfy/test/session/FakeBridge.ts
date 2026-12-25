/**
 * A ComfyUI with the `effect-comfy-bridge` add-on and a few nodes, for the
 * tests of `effect-comfy/session`. `FakeComfy` queues and reports the prompts.
 * This answers the add-on's routes, lets steps in as the add-on's
 * `Sessions.admit` does, and runs the nodes with ComfyUI's cache in front of
 * them: a node equal to one in the last prompt, or in the same one, does not
 * run.
 */
import {
  Array,
  Context,
  Duration,
  Effect,
  Formatter,
  Layer,
  Option,
  Order,
  Predicate,
  Record,
  Schema,
  String
} from "effect"
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import { ComfyConnection } from "../../src/index.ts"
import { Graph } from "../../src/graph/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"

// -----------------------------------------------------------------------------
// The nodes
// -----------------------------------------------------------------------------

export const Loader = Graph.node("Loader", {
  inputs: { name: Graph.file() },
  outputs: [
    ["MODEL", "MODEL"],
    ["CLIP", "CLIP"],
    ["VAE", "VAE"]
  ]
})
/** Gives how many nodes with this label have run, so that running twice shows. */
export const Count = Graph.node("Count", { inputs: { label: Graph.string() }, outputs: [["count", "INT"]] })
export const Add = Graph.node("Add", {
  inputs: { a: Graph.int(), b: Graph.int({ default: 0 }) },
  outputs: [["sum", "INT"]]
})
export const Sample = Graph.node("Sample", {
  inputs: { model: Graph.link("MODEL"), seed: Graph.int({ default: 1 }) },
  outputs: [["LATENT", "LATENT"]]
})
export const Decode = Graph.node("Decode", {
  inputs: { latent: Graph.link("LATENT") },
  outputs: [["IMAGE", "IMAGE"]]
})
export const Describe = Graph.node("Describe", {
  inputs: { image: Graph.link("IMAGE") },
  outputs: [
    ["width", "INT"],
    ["scale", "FLOAT"],
    ["caption", "STRING"],
    ["is_wide", "BOOLEAN"],
    ["image", "IMAGE"]
  ]
})
export const Paint = Graph.node("Paint", { inputs: { width: Graph.int() }, outputs: [["IMAGE", "IMAGE"]] })
/** Gives what `gives` says for an `INT`: `several`, `nothing`, `text` or `large`. */
export const Odd = Graph.node("Odd", { inputs: { gives: Graph.string() }, outputs: [["odd", "INT"]] })
export const Fail = Graph.node("Fail", {
  inputs: { after: Graph.opaque("*"), message: Graph.string({ default: "The node failed" }) },
  outputs: [["INT", "INT"]]
})
/** Saves a picture and has no outputs, as `SaveImage` had none. */
export const Save = Graph.node("Save", { inputs: { image: Graph.link("IMAGE") }, outputs: [] })
/** Saves a picture and gives it on, as `SaveImage` does now. */
export const SaveOn = Graph.node("SaveOn", {
  inputs: { image: Graph.link("IMAGE") },
  outputs: [["IMAGE", "IMAGE"]]
})

// ComfyUI runs a node that nothing reads only when its class is one of these,
// and leaves any other out without a word.
const outputNodes = ["Save", "SaveOn", "EffectComfyStep"]
// What `GET /object_info/{class}` says of two of the classes.
const renaming = (from: string, to: string, input: string) => ({
  new_node_id: to,
  old_node_id: from,
  old_widget_ids: null,
  input_mapping: [{ new_id: input, old_id: input }],
  output_mapping: null
})

// `GET /node_replacements`: two classes that ComfyUI has under another name.
const nodeReplacements = {
  OldSave: [renaming("OldSave", "Save", "image")],
  OldPaint: [renaming("OldPaint", "Paint", "width")]
}

const objectInfo = Record.fromEntries(
  Array.map(["Paint", "Save"], (name) => [
    name,
    { name, output_node: Array.contains(outputNodes, name), input: {}, output: name === "Paint" ? ["IMAGE"] : [] }
  ])
)

/** A value of a node, as the add-on describes it. */
type Value = Readonly<Record<string, unknown>> & { readonly kind: string }

const integer = (value: bigint | number): Value => ({ kind: "integer", integer: `${value}` })
const text = (value: string): Value => ({ kind: "text", text: value })
const network = (type: string): Value => ({
  kind: "object",
  type,
  holds: { model: { kind: "network", type: "Net", parameters: 9, dtypes: ["float16"] } },
  more: 0
})
const tensor = (shape: ReadonlyArray<number>, nan = false): Value => ({
  kind: "tensor",
  type: "torch.Tensor",
  shape,
  dtype: "float32",
  device: "cpu",
  range: { min: 0, max: 1 },
  nan,
  infinite: false
})

type Slot = ReadonlyArray<Value> | undefined
interface Ran {
  /** What each output gives; `undefined` for one that is blocked. */
  readonly outputs: ReadonlyArray<Slot>
  readonly report?: Readonly<Record<string, ReadonlyArray<unknown>>>
}
class NodeError extends Schema.TaggedError<NodeError, { readonly brand: unique symbol }>()("NodeError", {
  nodeId: Schema.String,
  exceptionType: Schema.String,
  message: Schema.String
}) {}

type Given = (name: string) => ReadonlyArray<Value>

const numberOf = (values: ReadonlyArray<Value>): number => Number(values[0]?.["integer"])
const textOf = (values: ReadonlyArray<Value>): string =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.String)(values[0]?.["text"]), () => "")

const odd: Readonly<Record<string, Slot>> = {
  several: [integer(1), integer(2)],
  nothing: undefined,
  text: [text("seven")],
  large: [integer(2n ** 60n)]
}

const running = (runs: ReadonlyMap<string, number>): Readonly<Record<string, (given: Given) => Ran>> => ({
  Loader: () => ({ outputs: [[network("ModelPatcher")], [network("CLIP")], [network("VAE")]] }),
  Count: (given) => ({ outputs: [[integer(runs.get(textOf(given("label"))) ?? 0)]] }),
  Decode: () => ({ outputs: [[tensor([1, 64, 64, 3])]] }),
  Add: (given) => ({ outputs: [[integer(numberOf(given("a")) + numberOf(given("b")))]] }),
  Sample: (given) => ({
    outputs: [
      [
        {
          kind: "record",
          type: "dict",
          entries: { samples: tensor([1, 4, 8, 8], numberOf(given("seed")) === 13) },
          more: 0
        }
      ]
    ]
  }),
  Describe: (given) => ({
    outputs: [
      [integer(512)],
      [{ kind: "number", number: 0.5 }],
      [text("a hill")],
      [{ kind: "boolean", boolean: true }],
      given("image")
    ]
  }),
  Paint: (given) => ({ outputs: [[tensor([1, 8, numberOf(given("width")), 3])]] }),
  Odd: (given) => ({ outputs: [Option.getOrUndefined(Record.get(odd, textOf(given("gives"))))] }),
  Save: () => ({ outputs: [], report: { images: [FakeComfy.outputImage] } }),
  SaveOn: (given) => ({ outputs: [given("image")], report: { images: [FakeComfy.outputImage] } })
})

// -----------------------------------------------------------------------------
// The add-on
// -----------------------------------------------------------------------------

// A value as `steps/collect` tells it: itself when it is plain, or its type.
const summaryOf = (value: Value): unknown =>
  Array.contains(["integer", "text", "number", "boolean"], value.kind) ? value : { kind: "other", type: value["type"] }

interface Step {
  readonly kept: Set<string>
  finished: boolean
  closed: boolean
}
interface Session {
  readonly values: Map<string, ReadonlyArray<Value>>
  readonly steps: Map<string, Step>
}

/** A request on its way to ComfyUI, and what sends it there. */
export type Network = (path: string, answer: Answer) => Answer
type Answer = Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>

export const lost = (path: string): Answer =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request: HttpClientRequest.post(path),
        description: "connection reset"
      })
    })
  )

/** What a test looks at, and changes. */
export class FakeBridge extends Context.Service<
  FakeBridge,
  {
    /** How often a node ran: a `Count` by its label, any other by its class. */
    readonly runs: (name: string) => number
    /** The workflows that were let in. */
    readonly workflows: Array<Readonly<Record<string, Node>>>
    /** The names of the values held, for every session that is open. */
    readonly held: () => ReadonlyArray<ReadonlyArray<string>>
    /** Forgets every session, as a restart of ComfyUI does. */
    readonly restart: () => void
    /** What stands between the program and ComfyUI. */
    network: Network
    /** What the add-on answers when a session opens, in place of its own. */
    opening: Option.Option<{ readonly status: number; readonly body: unknown }>
    /** The leases that were asked for, and how often a session was heard from. */
    readonly leases: Array<unknown>
    renewed: number
  }
>()("test/FakeBridge") {}

const Node = Schema.Struct({ class_type: Schema.String, inputs: Schema.Record(Schema.String, Schema.Unknown) })
type Node = typeof Node.Type
const Body = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      prompt: Schema.Record(Schema.String, Node),
      extra_data: Schema.StructWithRest(
        Schema.Struct({ effect_comfy: Schema.Struct({ key: Schema.String, step: Schema.String }) }),
        [Schema.Record(Schema.String, Schema.Unknown)]
      )
    }),
    [Schema.Record(Schema.String, Schema.Unknown)]
  )
)
const Asking = Schema.fromJsonString(
  Schema.Struct({
    protocol: Schema.optional(Schema.Finite),
    lease: Schema.optional(Schema.Unknown),
    step: Schema.optional(Schema.String),
    value: Schema.optional(Schema.String),
    index: Schema.optional(Schema.Finite),
    values: Schema.optional(Schema.Array(Schema.String)),
    steps: Schema.optional(Schema.Array(Schema.String))
  })
)
const decodeNode = Schema.decodeUnknownOption(Node)
const decodeBody = Schema.decodeUnknownOption(Body)
const decodeAsking = Schema.decodeUnknownOption(Asking)

const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Finite]))
const literal = (value: unknown): Value =>
  Predicate.isNumber(value) ? integer(value) : text(Predicate.isString(value) ? value : "")

const reply = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(request, Response.json(body, { status }))
const refusal = (request: HttpClientRequest.HttpClientRequest, status: number, type: string, more = {}) =>
  reply(request, status, { error: { type, message: `The fake add-on refused: ${type}`, ...more } })
const noPrompt = (request: HttpClientRequest.HttpClientRequest) =>
  reply(request, 400, {
    error: { type: "no_prompt", message: "No prompt provided", details: "No prompt provided", extra_info: {} },
    node_errors: {}
  })

const bytesOf = ({ body }: HttpClientRequest.HttpClientRequest): Uint8Array =>
  Predicate.isTagged(body, "Uint8Array") ? body.body : new Uint8Array()
const bodyText = (request: HttpClientRequest.HttpClientRequest): string => new TextDecoder().decode(bytesOf(request))

const makeFake = () => {
  const sessions = new Map<string, Session>()
  const owners = new Map<string, Session>()
  const runs = new Map<string, number>()
  let cache = new Map<string, Ran>()
  const fake: FakeBridge["Service"] = {
    runs: (name) => runs.get(name) ?? 0,
    workflows: [],
    held: () => Array.map([...sessions.values()], ({ values }) => [...values.keys()]),
    restart: () => {
      sessions.clear()
      owners.clear()
    },
    network: (_, answer) => answer,
    opening: Option.none(),
    leases: [],
    renewed: 0
  }

  // Runs what the prompt asks for and what that reads, as ComfyUI does when
  // the prompt's turn comes.
  const play = (workflow: Readonly<Record<string, Node>>, outputs: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const before = cache
      cache = new Map()
      const done = new Map<string, { readonly key: string; readonly ran: Ran }>()
      const reports: Record<string, Readonly<Record<string, ReadonlyArray<unknown>>>> = {}
      const visit = (id: string): Effect.Effect<{ readonly key: string; readonly ran: Ran }, NodeError> =>
        Effect.gen(function* () {
          const known = done.get(id)
          if (known !== undefined) {
            return known
          }
          const node = workflow[id] ?? { class_type: "", inputs: {} }
          const reads = new Map<string, Slot>()
          const parts: Array<unknown> = [node.class_type]
          const inputs = Array.sort(
            Record.toEntries(node.inputs),
            Order.mapInput(Order.String, ([name]: readonly [string, unknown]) => name)
          )
          for (const [name, value] of inputs) {
            if (isLink(value)) {
              const source = yield* visit(value[0])
              reads.set(name, source.ran.outputs[value[1]])
              parts.push([name, source.key, value[1]])
            } else {
              reads.set(name, [literal(value)])
              parts.push([name, value])
            }
          }
          const key = Formatter.formatJson(parts)
          const cached = cache.get(key) ?? before.get(key)
          const ran = cached ?? (yield* runNode(id, node, reads))
          cache.set(key, ran)
          const result = { key, ran }
          done.set(id, result)
          if (ran.report !== undefined) {
            reports[id] = ran.report
          }
          return result
        })
      for (const id of outputs) {
        if (Array.contains(outputNodes, workflow[id]?.class_type)) {
          yield* visit(id)
        }
      }
      return reports
    })
  const runNode = (id: string, node: Node, reads: ReadonlyMap<string, Slot>): Effect.Effect<Ran, NodeError> => {
    const given: Given = (name) => reads.get(name) ?? []
    const step = textOf(given("step"))
    const owner = owners.get(step)
    const state = owner?.steps.get(step)
    const raise = (message: string) => Effect.fail(new NodeError({ nodeId: id, exceptionType: "StepRefused", message }))
    if (Array.contains(["EffectComfyValue", "EffectComfyKeep", "EffectComfyStep"], node.class_type)) {
      if (owner === undefined || state === undefined || state.closed) {
        return raise("The program that queued this step has ended, or has given it up.")
      }
      if (node.class_type === "EffectComfyValue") {
        const value = owner.values.get(textOf(given("value")))
        return value === undefined ? raise("The program released this value") : Effect.succeed({ outputs: [value] })
      }
      if (node.class_type === "EffectComfyKeep") {
        const slot = textOf(given("slot"))
        const value = reads.get("value")
        if (value !== undefined) {
          owner.values.set(`${step}.${slot}`, value)
          state.kept.add(slot)
        }
        return Effect.succeed({ outputs: [[text("kept")]] })
      }
      state.finished = true
      return Effect.succeed({ outputs: [] })
    }
    const counted = node.class_type === "Count" ? textOf(given("label")) : node.class_type
    runs.set(counted, (runs.get(counted) ?? 0) + 1)
    if (node.class_type === "Fail") {
      return Effect.fail(
        new NodeError({ nodeId: id, exceptionType: "RuntimeError", message: textOf(given("message")) })
      )
    }
    return Option.match(Record.get(running(runs), node.class_type), {
      onNone: () => raise(`The fake has no class ${node.class_type}`),
      onSome: (run) => Effect.succeed(run((name) => given(name)))
    })
  }

  const answer = (request: HttpClientRequest.HttpClientRequest, url: URL): HttpClientResponse.HttpClientResponse => {
    const path = String.replace(url.pathname, "/api/effect_comfy/", "")
    const asking = Option.getOrElse(decodeAsking(bodyText(request)), (): typeof Asking.Type => ({}))
    if (path === "sessions/open") {
      fake.leases.push(asking.lease)
      if (Option.isSome(fake.opening)) {
        return reply(request, fake.opening.value.status, fake.opening.value.body)
      }
      const key = `key-${fake.leases.length}`
      sessions.set(key, { values: new Map(), steps: new Map() })
      return reply(request, 200, { version: "0.1.0", protocol: asking.protocol, key, lease: asking.lease })
    }
    const key = request.headers["x-effect-comfy-key"] ?? ""
    if (path === "sessions/close") {
      sessions.delete(key)
      return reply(request, 200, {})
    }
    const session = sessions.get(key)
    if (session === undefined) {
      return refusal(request, 401, "unknown_session")
    }
    if (path === "sessions/renew") {
      fake.renewed += 1
      return reply(request, 200, {})
    }
    if (path === "steps/collect") {
      const step = asking.step ?? ""
      const found = session.steps.get(step)
      const kept = Array.flatMap([...(found?.kept ?? [])], (slot) => {
        const items = session.values.get(`${step}.${slot}`)
        return items === undefined
          ? []
          : [[slot, { items: Array.map(items, (item) => summaryOf(item)), more: 0 }] as const]
      })
      return reply(request, 200, {
        arrived: found !== undefined,
        finished: found?.finished ?? false,
        closed: found?.closed ?? false,
        values: Record.fromEntries(kept)
      })
    }
    if (path === "values/release") {
      for (const value of asking.values ?? []) {
        session.values.delete(value)
      }
      for (const name of asking.steps ?? []) {
        const step = session.steps.get(name) ?? { kept: new Set<string>(), finished: false, closed: false }
        step.closed = true
        owners.set(name, session)
        session.steps.set(name, step)
        for (const slot of step.kept) {
          session.values.delete(`${name}.${slot}`)
        }
        step.kept.clear()
      }
      return reply(request, 200, {})
    }
    if (path === "pictures/give") {
      if (bytesOf(request)[0] !== 0x89) {
        return refusal(request, 415, "not_a_picture")
      }
      session.values.set(url.searchParams.get("value") ?? "", [tensor([1, 2, 2, 3])])
      return reply(request, 200, { shape: [1, 2, 2, 3] })
    }
    const values = session.values.get(asking.value ?? "")
    if (values === undefined) {
      return refusal(request, 404, "unknown_value")
    }
    if (path === "values/describe") {
      return reply(request, 200, { items: values, more: 0 })
    }
    const shape = values[0]?.["shape"]
    const count = Array.isArray(shape) ? Number(shape[0]) : 0
    return (asking.index ?? 0) < count
      ? HttpClientResponse.fromWeb(
          request,
          new Response(new Uint8Array([0x89, asking.index ?? 0]), {
            headers: { "content-type": "image/png", "x-effect-comfy-count": `${count}` }
          })
        )
      : refusal(request, 415, "not_a_picture")
  }
  // The add-on's look at a prompt: the key comes out, and a step gets in once.
  const admit = (request: HttpClientRequest.HttpClientRequest): Option.Option<HttpClientRequest.HttpClientRequest> =>
    Option.flatMap(decodeBody(bodyText(request)), (body) => {
      const { effect_comfy: ticket, ...extra } = body.extra_data
      const session = sessions.get(ticket.key)
      if (session === undefined || owners.has(ticket.step)) {
        return Option.none()
      }
      owners.set(ticket.step, session)
      session.steps.set(ticket.step, { kept: new Set(), finished: false, closed: false })
      fake.workflows.push(body.prompt)
      return Option.some(HttpClientRequest.bodyJsonUnsafe(request, { ...body, extra_data: extra }))
    })

  const behind = ({ baseUrl, http }: ComfyConnection.ComfyConnection["Service"]): HttpClient.HttpClient => {
    const client = HttpClient.make((sent, url) => {
      const request = HttpClientRequest.setUrl(sent, `${url.pathname}${url.search}`)
      const respond = (): Answer => {
        if (String.startsWith(url.pathname, "/api/effect_comfy/")) {
          return Effect.sync(() => answer(request, url))
        }
        return url.pathname === "/api/prompt" && request.method === "POST"
          ? Effect.suspend(() =>
              Option.match(admit(request), {
                onNone: () => Effect.succeed(noPrompt(request)),
                onSome: (admitted) => http.execute(admitted)
              })
            )
          : http.execute(request)
      }
      return Effect.suspend(() =>
        fake.network(
          url.pathname,
          Effect.suspend(() => respond())
        )
      )
    })
    return HttpClient.mapRequest(client, (request) => HttpClientRequest.prependUrl(request, baseUrl.origin))
  }

  return { behind, fake, play }
}

const { Fail: Failed, Succeed } = FakeComfy.Outcome.cases

/** A `ComfyConnection` to the fake, with `FakeBridge` to look inside. */
export const layer: Layer.Layer<ComfyConnection.ComfyConnection | FakeBridge> = Layer.unwrap(
  Effect.sync(() => {
    const { behind, fake, play } = makeFake()
    const Comfy = FakeComfy.layerClientWith({
      objectInfo,
      nodeReplacements,
      onPrompt: ({ outputs, workflow }) =>
        Effect.match(play(Record.getSomes(Record.map(workflow, (node) => decodeNode(node))), outputs ?? []), {
          onFailure: ({ exceptionType, message, nodeId }) => Failed.make({ nodeId, exceptionType, message }),
          onSuccess: (reports) => Succeed.make({ outputs: reports })
        })
    })
    const Connection = Layer.effect(
      ComfyConnection.ComfyConnection,
      Effect.map(ComfyConnection.ComfyConnection, (connection) =>
        ComfyConnection.ComfyConnection.of({
          ...connection,
          http: behind(connection),
          // Short, for the tests in which ComfyUI does not answer.
          checkAfter: Duration.millis(50),
          unreachableAfter: Duration.millis(600)
        })
      )
    )
    return Layer.merge(Connection.pipe(Layer.provide(Comfy)), Layer.succeed(FakeBridge, fake))
  })
)
