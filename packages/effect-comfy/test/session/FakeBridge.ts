/**
 * A ComfyUI with the `effect-comfy-bridge` add-on, for the tests of
 * `effect-comfy/session`. `FakeComfy` queues and reports the prompts, with the
 * nodes of `nodes.ts` behind ComfyUI's cache (`cachingRunner.ts`). This is the
 * add-on: it answers its routes, and lets a step in once, as `Sessions.admit`
 * of `bridge/sessions.py` does.
 */
import {
  Array,
  Context,
  Effect,
  Latch,
  Layer,
  MutableRef,
  Option,
  Predicate,
  Record,
  Schema,
  Stream,
  String,
  SubscriptionRef
} from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyConnection } from "../../src/index.ts"
import { IfRunning } from "../../src/internal/ifRunning.ts"
import { NodeSession } from "../../src/session/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { passes, routed, type Routes } from "../network.ts"
import { make as makeRunner, Node, type Workflow } from "./cachingRunner.ts"
import {
  type Given,
  NodeError,
  nodeReplacements,
  objectInfo,
  type Ran,
  runNode,
  tensor,
  text,
  textOf,
  type Value
} from "./nodes.ts"

interface Step {
  /** The slots it held a value of. */
  readonly kept: ReadonlyArray<string>
  readonly finished: boolean
  readonly closed: boolean
}

interface Session {
  readonly values: Readonly<Record<string, ReadonlyArray<Value>>>
  readonly steps: Readonly<Record<string, Step>>
}

/** What is in the fake, and what happened to it. */
interface State {
  /** The open sessions, by their keys. */
  readonly sessions: Readonly<Record<string, Session>>
  /** How often nodes of each class ran. */
  readonly runs: Readonly<Record<string, number>>
  /** The workflows that were let in. */
  readonly workflows: ReadonlyArray<Workflow>
  /** What came with each of them as `extra_data`, beside what is for the add-on. */
  readonly extras: ReadonlyArray<Readonly<Record<string, unknown>>>
  /** The path of each request that starts a ComfyUI on demand (`effect-comfy/local`), when there is none. */
  readonly starting: ReadonlyArray<string>
  /** The lease, in seconds, that each session was opened with. */
  readonly leases: ReadonlyArray<number>
  /** How often a program said that it is still there. */
  readonly renewals: number
}

/** The names of the values held, for each session that is open. */
export const held = ({ sessions }: State): ReadonlyArray<ReadonlyArray<string>> =>
  Array.map(Record.values(sessions), ({ values }) => Record.keys(values))

/** How many values are held, in all sessions. */
export const heldCount = (state: State): number => Array.flatten(held(state)).length

/** Whether the last of a step's nodes ran. */
export const hasFinished = ({ sessions }: State, step: string): boolean =>
  Record.some(sessions, ({ steps }) => Option.exists(Record.get(steps, step), ({ finished }) => finished))

export class FakeBridge extends Context.Service<
  FakeBridge,
  {
    readonly state: Effect.Effect<State>
    /** Waits until the state is as `holds` says. */
    readonly until: (holds: (state: State) => boolean) => Effect.Effect<void>
    /** Forgets every session, as a ComfyUI that restarts does. */
    readonly restart: Effect.Effect<void>
    /** What each `Wait` waits for. */
    readonly gate: Latch.Latch
    /** Changes the network between the program and ComfyUI. */
    readonly reach: (routes: Routes) => Effect.Effect<void>
  }
>()("test/FakeBridge") {}

const newStep: Step = { kept: [], finished: false, closed: false }

// -----------------------------------------------------------------------------
// The add-on's nodes
// -----------------------------------------------------------------------------

const ownerOf = ({ sessions }: State, step: string) =>
  Record.findFirst(sessions, ({ steps }) => Record.has(steps, step))

const withSession = (state: State, key: string, change: (session: Session) => Session): State => ({
  ...state,
  sessions: Record.map(state.sessions, (session, each) => (each === key ? change(session) : session))
})

const withStep = (session: Session, name: string, change: (step: Step) => Step): Session => ({
  ...session,
  steps: Record.set(session.steps, name, change(Option.getOrElse(Record.get(session.steps, name), () => newStep)))
})

const nothing: Ran = { outputs: [], report: Option.none() }

const ours: Readonly<
  Record<
    string,
    (options: {
      readonly state: State
      readonly key: string
      readonly session: Session
      readonly step: string
      readonly given: Given
    }) => Option.Option<readonly [Ran, State]>
  >
> = {
  EffectComfyValue: ({ given, session, state }) =>
    Option.map(Record.get(session.values, textOf(given("value"))), (value) => [
      { ...nothing, outputs: [Option.some(value)] },
      state
    ]),
  EffectComfyKeep: ({ given, key, state, step }) => {
    const slot = textOf(given("slot"))
    const kept = Option.match(given("value"), {
      onNone: () => state,
      onSome: (value) =>
        withSession(state, key, (session) => ({
          ...withStep(session, step, (each) => ({ ...each, kept: Array.append(each.kept, slot) })),
          values: Record.set(session.values, `${step}.${slot}`, value)
        }))
    })
    return Option.some([{ ...nothing, outputs: [Option.some([text("kept")])] }, kept])
  },
  EffectComfyStep: ({ key, state, step }) =>
    Option.some([
      nothing,
      withSession(state, key, (session) => withStep(session, step, (each) => ({ ...each, finished: true })))
    ])
}

// -----------------------------------------------------------------------------
// The add-on's routes
// -----------------------------------------------------------------------------

type Request = HttpClientRequest.HttpClientRequest
type Answer = readonly [status: number, body: unknown] | Response

const refusal = (status: number, type: string): Answer => [
  status,
  { error: { type, message: `The fake add-on refused: ${type}` } }
]
const done: Answer = [200, {}]

const bytesOf = ({ body }: Request): Uint8Array =>
  Predicate.isTagged(body, "Uint8Array") ? body.body : new Uint8Array()
const bodyOf = (request: Request): string => new TextDecoder().decode(bytesOf(request))

interface Asked {
  readonly state: State
  readonly key: string
  readonly session: Session
  readonly request: Request
  readonly url: URL
}
type Route = (asked: Asked) => readonly [Answer, State]

/** A route that takes a JSON body. */
const taking = <A>(
  body: Schema.ConstraintDecoder<A>,
  answer: (given: A, asked: Asked) => readonly [Answer, State]
): Route => {
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(body))
  return (asked) => answer(Option.getOrThrow(decode(bodyOf(asked.request))), asked)
}

// A value as `steps/collect` tells it: itself when it is plain, or its type.
const summaryOf = (value: Value): unknown =>
  Array.contains(["integer", "text", "number", "boolean"], value.kind) ? value : { kind: "other", type: value["type"] }

const valueNamed = (session: Session, name: string, answer: (value: ReadonlyArray<Value>) => Answer): Answer =>
  Option.match(Record.get(session.values, name), {
    onNone: () => refusal(404, "unknown_value"),
    onSome: (value) => answer(value)
  })

const pictureOf = ([value]: ReadonlyArray<Value>, index: number): Answer => {
  const shape = value?.["shape"]
  const count = Array.isArray(shape) ? Number(shape[0]) : 0
  return index < count
    ? new Response(new Uint8Array([0x89, index]), {
        headers: { "content-type": "image/png", "x-effect-comfy-count": `${count}` }
      })
    : refusal(415, "not_a_picture")
}

const routes: Readonly<Record<string, Route>> = {
  "sessions/renew": ({ state }) => [done, { ...state, renewals: state.renewals + 1 }],
  "sessions/close": ({ key, state }) => [done, { ...state, sessions: Record.remove(state.sessions, key) }],
  "steps/collect": taking(Schema.Struct({ step: Schema.String }), ({ step }, { session, state }) => {
    const { closed, finished, kept } = Option.getOrElse(Record.get(session.steps, step), () => newStep)
    const values = Array.flatMap(kept, (slot) =>
      Option.toArray(
        Option.map(
          Record.get(session.values, `${step}.${slot}`),
          (items) => [slot, { items: Array.map(items, (item) => summaryOf(item)), more: 0 }] as const
        )
      )
    )
    const arrived = Record.has(session.steps, step)
    return [[200, { arrived, finished, closed, values: Record.fromEntries(values) }], state]
  }),
  "values/release": taking(
    Schema.Struct({
      values: Schema.optional(Schema.Array(Schema.String)),
      steps: Schema.optional(Schema.Array(Schema.String))
    }),
    ({ steps = [], values = [] }, { key, state }) => [
      done,
      withSession(state, key, (session) => ({
        values: Record.filter(
          session.values,
          (_, name) =>
            !Array.contains(values, name) && !Array.some(steps, (step) => String.startsWith(name, `${step}.`))
        ),
        steps: Array.reduce(steps, session, (each, step) =>
          withStep(each, step, (known) => ({ ...known, kept: [], closed: true }))
        ).steps
      }))
    ]
  ),
  "values/describe": taking(Schema.Struct({ value: Schema.String }), ({ value }, { session, state }) => [
    valueNamed(session, value, (items) => [200, { items, more: 0 }]),
    state
  ]),
  "pictures/read": taking(
    Schema.Struct({ value: Schema.String, index: Schema.Finite }),
    ({ index, value }, { session, state }) => [valueNamed(session, value, (items) => pictureOf(items, index)), state]
  ),
  "pictures/give": ({ key, request, state, url }) => {
    const shape = url.searchParams.get("type") === "MASK" ? [1, 2, 2] : [1, 2, 2, 3]
    const name = url.searchParams.get("value") ?? ""
    return bytesOf(request)[0] === 0x89
      ? [
          [200, { shape }],
          withSession(state, key, (session) => ({
            ...session,
            values: Record.set(session.values, name, [tensor(shape)])
          }))
        ]
      : [refusal(415, "not_a_picture"), state]
  }
}

const Opening = Schema.Struct({ protocol: Schema.Finite, lease: Schema.Finite })
const decodeOpening = Schema.decodeUnknownOption(Schema.fromJsonString(Opening))

const open = (request: Request, state: State): readonly [Answer, State] => {
  const { lease, protocol } = Option.getOrThrow(decodeOpening(bodyOf(request)))
  const key = `key-${state.leases.length + 1}`
  return [
    [200, { version: "0.0.0", protocol, key, lease }],
    {
      ...state,
      leases: Array.append(state.leases, lease),
      sessions: Record.set(state.sessions, key, { values: {}, steps: {} })
    }
  ]
}

/** What the add-on answers at `url`, and the state after it. */
const answer = (request: Request, url: URL, state: State): readonly [Answer, State] => {
  const path = String.replace(url.pathname, "/api/effect_comfy/", "")
  if (path === "sessions/open") {
    return open(request, state)
  }
  const key = request.headers["x-effect-comfy-key"] ?? ""
  return Option.match(Option.all({ route: Record.get(routes, path), session: Record.get(state.sessions, key) }), {
    onNone: () => [refusal(401, "unknown_session"), state],
    onSome: ({ route, session }) => route({ state, key, session, request, url })
  })
}

// -----------------------------------------------------------------------------
// The two in one
// -----------------------------------------------------------------------------

const Prompt = Schema.Struct({
  prompt: Schema.Record(Schema.String, Node),
  extra_data: Schema.StructWithRest(
    Schema.Struct({ effect_comfy: Schema.Struct({ key: Schema.String, step: Schema.String }) }),
    [Schema.Record(Schema.String, Schema.Unknown)]
  )
})
const decodePrompt = Schema.decodeUnknownOption(Schema.fromJsonString(Prompt))

/** The state once a step got in, or none for one that is turned away: a step gets in once. */
const admit = (request: Request, state: State): Option.Option<State> =>
  Option.flatMap(decodePrompt(bodyOf(request)), ({ extra_data: { effect_comfy: ticket, ...extra }, prompt }) =>
    Record.has(state.sessions, ticket.key) && Option.isNone(ownerOf(state, ticket.step))
      ? Option.some({
          ...withSession(state, ticket.key, (session) => withStep(session, ticket.step, (step) => step)),
          workflows: Array.append(state.workflows, prompt),
          extras: Array.append(state.extras, extra)
        })
      : Option.none()
  )

const noPrompt: Answer = [
  400,
  {
    error: { type: "no_prompt", message: "No prompt provided", details: "No prompt provided", extra_info: {} },
    node_errors: {}
  }
]

const start: State = { sessions: {}, runs: {}, workflows: [], extras: [], starting: [], leases: [], renewals: 0 }

const web = (request: Request, given: Answer) =>
  HttpClientResponse.fromWeb(request, given instanceof Response ? given : Response.json(given[1], { status: given[0] }))

/** The HTTP client of a ComfyUI that has the add-on, over `http`, that of one without it. */
const withAddOn = (http: HttpClient.HttpClient, state: SubscriptionRef.SubscriptionRef<State>) =>
  HttpClient.make((sent, url) => {
    const request = HttpClientRequest.setUrl(sent, `${url.pathname}${url.search}`)
    return Effect.andThen(noteStart(state, url.pathname), respond(http, state, request, url))
  })

/** Keeps the path of a request that is not only for a ComfyUI which runs already. */
const noteStart = (state: SubscriptionRef.SubscriptionRef<State>, path: string) =>
  Effect.flatMap(IfRunning, (only) =>
    only
      ? Effect.void
      : SubscriptionRef.update(state, (now) => ({ ...now, starting: Array.append(now.starting, path) }))
  )

const respond = (
  http: HttpClient.HttpClient,
  state: SubscriptionRef.SubscriptionRef<State>,
  request: Request,
  url: URL
) => {
  if (String.startsWith(url.pathname, "/api/effect_comfy/")) {
    return Effect.map(
      SubscriptionRef.modify(state, (now) => answer(request, url, now)),
      (given) => web(request, given)
    )
  }
  if (url.pathname !== "/api/prompt" || request.method !== "POST") {
    return http.execute(request)
  }
  return Effect.flatMap(
    SubscriptionRef.modify(state, (now) =>
      Option.match(admit(request, now), {
        onNone: () => [false, now] as const,
        onSome: (next) => [true, next] as const
      })
    ),
    (isIn) => (isIn ? http.execute(request) : Effect.succeed(web(request, noPrompt)))
  )
}

/** What happens to the add-on as a node of some classes runs. */
const meanwhile: Readonly<Record<string, (state: State) => State>> = {
  Expire: (state) => ({ ...state, sessions: {} }),
  GiveUp: (state) => ({
    ...state,
    sessions: Record.map(state.sessions, (session) => ({
      ...session,
      steps: Record.map(session.steps, (step) => ({ ...step, closed: true }))
    }))
  })
}

/** Runs one node: the add-on's own, or one of `nodes.ts`. */
const runIn = (state: SubscriptionRef.SubscriptionRef<State>, gate: Latch.Latch) =>
  Effect.fnUntraced(function* (nodeId: string, classType: string, given: Given) {
    const now = yield* SubscriptionRef.get(state)
    const runs = Option.getOrElse(Record.get(now.runs, classType), () => 0) + 1
    if (!Record.has(ours, classType)) {
      const change = Option.getOrElse(Record.get(meanwhile, classType), () => (same: State) => same)
      yield* SubscriptionRef.set(state, change({ ...now, runs: Record.set(now.runs, classType, runs) }))
      if (classType === "Wait") {
        yield* gate.await
      }
      return yield* runNode({ nodeId, classType, given, runs })
    }
    const step = textOf(given("step"))
    const played = Option.gen(function* () {
      const [key, session] = yield* ownerOf(now, step)
      const { closed } = yield* Record.get(session.steps, step)
      const play = yield* Record.get(ours, classType)
      return yield* closed ? Option.none() : play({ state: now, key, session, step, given })
    })
    const [ran, next] = yield* Effect.mapError(
      Effect.fromOption(played),
      () => new NodeError({ nodeId, exceptionType: "StepRefused", message: "The add-on refused this node" })
    )
    yield* SubscriptionRef.set(state, next)
    return ran
  })

const { Fail: Failed, Succeed } = FakeComfy.Outcome.cases
const decodeWorkflow = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Node))

/** A `ComfyConnection` to the fake, and `FakeBridge` to look inside. */
export const layer: Layer.Layer<ComfyConnection.ComfyConnection | FakeBridge> = Layer.unwrap(
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.make(start)
    const network = MutableRef.make<Routes>(passes)
    const gate = yield* Latch.make()
    const run = yield* makeRunner(runIn(state, gate))
    const Comfy = FakeComfy.layerClientWith({
      objectInfo,
      nodeReplacements,
      onPrompt: ({ outputs, workflow }) =>
        Effect.flatMap(Effect.orDie(decodeWorkflow(workflow)), (nodes) =>
          Effect.match(run(nodes, outputs ?? []), {
            onFailure: ({ exceptionType, message, nodeId }) => Failed.make({ nodeId, exceptionType, message }),
            onSuccess: (reports) => Succeed.make({ outputs: reports })
          })
        )
    })
    const Connection = Layer.effect(
      ComfyConnection.ComfyConnection,
      Effect.map(ComfyConnection.ComfyConnection, (connection) => {
        const http = routed(withAddOn(connection.http, state), () => MutableRef.get(network))
        return ComfyConnection.ComfyConnection.of({
          ...connection,
          http: HttpClient.mapRequest(http, (request) =>
            HttpClientRequest.prependUrl(request, connection.baseUrl.origin)
          )
        })
      })
    )
    return Layer.merge(
      Connection.pipe(Layer.provide(Comfy)),
      Layer.succeed(
        FakeBridge,
        FakeBridge.of({
          state: SubscriptionRef.get(state),
          until: (holds) => Effect.asVoid(Stream.runHead(Stream.filter(SubscriptionRef.changes(state), holds))),
          restart: SubscriptionRef.update(state, (now) => ({ ...now, sessions: {} })),
          gate,
          reach: (next) => Effect.sync(() => MutableRef.set(network, next))
        })
      )
    )
  })
)

/** A session with a fake of its own. `another` opens one more with the same ComfyUI. */
export const openSession = Effect.fnUntraced(function* (options?: NodeSession.Options) {
  const context = yield* Layer.build(layer)
  const another = (more?: NodeSession.Options) => Effect.provideContext(NodeSession.make(more), context)
  return { fake: Context.get(context, FakeBridge), session: yield* another(options), another }
})

/** Does `effect` while time passes, for what is tried again a little later. */
export const inTime = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(effect, Effect.forever(TestClock.adjust("100 millis")))
