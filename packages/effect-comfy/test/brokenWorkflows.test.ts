/**
 * What a call answers to something other than the workflow it takes: the same
 * failure however the call reaches ComfyUI, before ComfyUI is asked for anything.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, MutableRef, Option, Record, type Scope, Stream } from "effect"
import type { HttpServerError } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyError, ComfyPreflight, ComfySchema } from "../src/index.ts"
import { ComfyBackends, ComfyPool, type PoolError } from "../src/pool/index.ts"
import { Samples } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import { openHost, openPoolHost } from "./hosts.ts"
import * as Network from "./network.ts"
import { gpu0, gpu1, openPool } from "./pools.ts"
import { save } from "./templates.ts"
import { untyped } from "./untyped.ts"

type Client = ComfyClient.ComfyClient["Service"]
type Connection = ComfyConnection.ComfyConnection["Service"]

const over =
  <E>(clients: Layer.Layer<ComfyClient.ComfyClient, E, ComfyConnection.ComfyConnection>) =>
  (connection: Connection) =>
    Effect.map(
      Layer.build(Layer.fresh(clients).pipe(Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection)))),
      (built) => Context.get(built, ComfyClient.ComfyClient)
    )

const Backends = ComfyBackends.layerFromConnection()
const aClient = over(ComfyClient.layerFromConnection)
const aPool = over(ComfyPool.layerComfyClient().pipe(Layer.provide(Backends)))

// A pool's own handlers for one of its backends, called as a client is.
const aHandle = (connection: Connection): Effect.Effect<Client, PoolError.UnknownBackend, Scope.Scope> =>
  Effect.gen(function* () {
    const built = yield* Layer.build(
      Layer.fresh(Backends).pipe(Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection)))
    )
    const { procedures } = yield* Context.get(built, ComfyBackends.ComfyBackends).get(ComfyBackends.defaultBackendId)
    return untyped((name: keyof ComfyBackends.BackendProcedures, payload: never) => procedures[name](payload))
  })

// A client of a host over two backends, with `recorder` in front of each.
const aPoolHost = Effect.fnUntraced(function* (_: Connection, recorder: Network.Router) {
  const pool = yield* openPool([{}, {}])
  yield* Effect.forEach([gpu0, gpu1], (id) => pool.reach(id, { ...Network.up, http: recorder }))
  return yield* (yield* openPoolHost(pool)).poolClient()
})

const path = ComfySchema.WorkflowPath.make("fox.json")
const promptId = ComfySchema.PromptId.make("7d1f7c52-0a43-4f2e-9b7e-0a5f6d0c1e2b")

type Call = (comfy: Client, workflow: never) => Effect.Effect<unknown, { readonly message: string }>

// The calls that take a workflow, by the formats they take.
const calls = {
  api: {
    Run: (comfy: Client, workflow: never) => Stream.runDrain(comfy("Run", { workflow })),
    "Run with an id": (comfy: Client, workflow: never) => Stream.runDrain(comfy("Run", { workflow, promptId })),
    QueuePrompt: (comfy: Client, workflow: never) => comfy("QueuePrompt", { workflow }),
    "QueuePrompt with an id": (comfy: Client, workflow: never) => comfy("QueuePrompt", { workflow, promptId }),
    "ComfyPreflight.check": (comfy: Client, workflow: never) =>
      Effect.provideService(ComfyPreflight.check(workflow), ComfyClient.ComfyClient, comfy)
  },
  either: {
    RunTemplate: (comfy: Client, workflow: never) =>
      Stream.runDrain(comfy("RunTemplate", { source: ComfySchema.TemplateSource.cases.Inline.make({ workflow }) })),
    DescribeTemplate: (comfy: Client, workflow: never) =>
      comfy("DescribeTemplate", { source: ComfySchema.TemplateSource.cases.Inline.make({ workflow }) })
  },
  editor: {
    SaveWorkflow: (comfy: Client, workflow: never) => comfy("SaveWorkflow", { path, workflow })
  }
}

const editorFile =
  "This workflow is as ComfyUI's editor saves it (File > Save), and this takes ComfyUI's API format. Run it with RunTemplate, which takes both, convert it with EditorWorkflow.toApi, or export it from ComfyUI with File > Export (API)."
const apiFile =
  "This workflow is in ComfyUI's API format (File > Export (API)), and this takes the format its editor saves. Save it from ComfyUI with File > Save, or lay it out with EditorWorkflow.fromApi."
const requestBody =
  "This is what is sent to ComfyUI to queue a workflow, not the workflow. Give what its prompt field holds."
const noWorkflow =
  "This is not a ComfyUI workflow. Save one from ComfyUI with File > Save, or export it with File > Export (API)."
const unreadable = (why: string) =>
  `This workflow cannot be read: ${why}\nCorrect it there, or save the workflow from ComfyUI again.`
const noClass = unreadable(
  'This node has no class_type, which ComfyUI leaves out for a node that it does not have\n  at ["2"]["class_type"]'
)
const noInputs = unreadable('Missing key\n  at ["2"]["inputs"]')
const noNode = unreadable('Expected object\n  at ["2"]')
const noType = unreadable('Missing key\n  at ["nodes"][0]["type"]')

type Takes = keyof typeof calls

const broken: Readonly<Record<string, readonly [workflow: unknown, says: Partial<Readonly<Record<Takes, string>>>]>> = {
  "as the editor saves it": [Samples.txt2imgEditor, { api: editorFile }],
  "in the API format": [Samples.txt2img, { editor: apiFile }],
  "in the body of a request": [
    { prompt: Samples.txt2img },
    { api: requestBody, either: requestBody, editor: requestBody }
  ],
  "with a node of no class": [
    { "1": save(["2", 0]), "2": { inputs: {} } },
    { api: noClass, either: noClass }
  ],
  "with a node of no inputs": [
    { "1": save(["2", 0]), "2": { class_type: "LoadImage" } },
    { api: noInputs, either: noInputs }
  ],
  "with a text for a node": [
    { "1": save(["2", 0]), "2": "a fox" },
    { api: noNode, either: noNode }
  ],
  "with a node of no type, as the editor calls it": [
    { nodes: [{ id: 1 }], links: [] },
    { either: noType, editor: noType }
  ],
  "that is a list": [[Samples.txt2img], { api: noWorkflow, either: noWorkflow, editor: noWorkflow }],
  "that is a text": ["a fox", { api: noWorkflow, either: noWorkflow, editor: noWorkflow }],
  "that is nothing": [undefined, { api: noWorkflow, either: noWorkflow, editor: noWorkflow }]
}

const refusals = Array.flatMap(Record.toEntries(broken), ([what, [workflow, says]]) =>
  Array.flatMap(Record.toEntries(calls), ([takes, taking]) =>
    Option.match(Option.fromUndefinedOr(says[takes]), {
      onNone: () => [],
      onSome: (message) =>
        Array.map(Record.toEntries<string, Call>(taking), ([name, call]) => ({
          at: `${name}: a workflow ${what}`,
          call,
          message,
          workflow
        }))
    })
  )
)

type Around = Layer.Success<typeof FakeComfyNode> | Effect.Services<ReturnType<typeof openHost | typeof aPoolHost>>

layer(FakeComfyNode)("a workflow that is broken, or not one", (it) => {
  it.effect.each<
    readonly [
      client: string,
      open: (
        connection: Connection,
        recorder: Network.Router
      ) => Effect.Effect<Client, HttpServerError.ServeError | PoolError.UnknownBackend, Around>
    ]
  >([
    ["a client in this process", aClient],
    ["a pool's client", aPool],
    ["a pool's handle on a backend", aHandle],
    [
      "a host's client over WebSocket",
      (connection) => Effect.flatMap(openHost({}, { connection }), (host) => host.client())
    ],
    [
      "a host's client over HTTP",
      (connection) => Effect.flatMap(openHost({ protocol: "http" }, { connection }), (host) => host.client())
    ],
    ["a client of a host over two backends", aPoolHost]
  ])("is refused by %s, with what to do about it, and ComfyUI is asked for nothing", ([, open]) =>
    Effect.gen(function* () {
      const asked = MutableRef.make<ReadonlyArray<string>>([])
      const recorder: Network.Router = (request) => {
        MutableRef.update(asked, (all) => [...all, request.path])
        return Network.passes
      }
      const { connection } = yield* Network.through((request) => recorder(request))
      const comfy = yield* open(connection, (request) => recorder(request))
      const answers = yield* Effect.forEach(refusals, ({ at, call, workflow }) =>
        Effect.map(Effect.flip(Effect.asVoid(call(comfy, untyped(workflow)))), (error) => {
          assert.instanceOf(error, ComfyError.PromptValidationError, at)
          return [at, error.errorType, error.message]
        })
      )
      assert.deepStrictEqual(
        answers,
        Array.map(refusals, ({ at, message }) => [at, "invalid_workflow", message])
      )
      assert.deepStrictEqual(MutableRef.get(asked), [])
    })
  )

  // Reading a large workflow takes a while, and a pool's backend checks what it is given too.
  it.effect("is told by one check, also in a pool that hands the call on to a backend", () =>
    Effect.gen(function* () {
      const reads = MutableRef.make(0)
      const workflow = {
        ...Samples.txt2img,
        "20": {
          ...save(["8", 0]),
          get _meta() {
            MutableRef.increment(reads)
            return { title: "Fox" }
          }
        }
      }
      const { connection } = yield* Network.through(() => Network.passes)
      const readsOf = (open: typeof aClient) =>
        Effect.gen(function* () {
          const comfy = yield* open(connection)
          MutableRef.set(reads, 0)
          yield* comfy("QueuePrompt", { workflow })
          const queueing = MutableRef.getAndSet(reads, 0)
          yield* Stream.runDrain(comfy("Run", { workflow }))
          return [queueing, MutableRef.get(reads)]
        })
      assert.deepStrictEqual(yield* readsOf(aPool), yield* readsOf(aClient))
    })
  )
})
