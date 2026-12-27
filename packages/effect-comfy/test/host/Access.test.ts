/**
 * Whom a host of several ComfyUIs lets in, and how far: what each token and
 * login opens, by the host's own addresses and by those of one backend.
 */
import { NodeHttpClient } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Formatter, Predicate, Record, Schema, Stream } from "effect"
import { HttpClientError } from "effect/http"
import { RpcClientError } from "effect/rpc"
import { ComfyConnection, ComfyError, ComfySchema, RpcGuards } from "../../src/index.ts"
import type { MultiHost } from "../../src/host/index.ts"
import { PoolError, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { defectOf } from "../defects.ts"
import { adminToken, bearer, logIn, openPoolHost, rpcOf } from "../hosts.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"

const protocols = ["websocket", "http"] as const
const { token } = FakeComfy
const gpu9 = PoolSchema.BackendId.make("gpu-9")

type Host = Effect.Success<ReturnType<typeof openPoolHost>>
type Sent = Readonly<Record<string, string>>

const isUnauthorized = Schema.is(RpcGuards.Unauthorized)
const isRequestError = Schema.is(ComfyError.ComfyRequestError)
const isClientError = Schema.is(RpcClientError.RpcClientError)
const isStatus = Schema.is(Schema.instanceOf(HttpClientError.StatusCodeError))

const isRefused = (error: unknown) =>
  isUnauthorized(error) ||
  (isRequestError(error) && error.status === 401) ||
  (isClientError(error) && isStatus(error.reason.cause) && error.reason.cause.response.status === 401)

const isAbsent = (error: unknown) => isClientError(error) && Predicate.isTagged(error.reason, "RpcClientDefect")

// What came of trying a door.
const tried = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.match(call, {
    onSuccess: () => "open",
    onFailure: (error) => (isRefused(error) ? "shut" : isAbsent(error) ? "absent" : Formatter.format(error))
  })
const seen = (host: Host, path: string, sent: Sent) =>
  Effect.map(host.send("GET", path, sent), ({ status }) =>
    status === 200 ? "open" : status === 401 ? "shut" : `${status}`
  )

const image = `images/${FakeComfy.outputImage.filename}`
const promptId = ComfySchema.PromptId.make("6a1f0f5e-8c4e-4d0a-9d3c-0e7a5b1c2d3e")

const doors = {
  "an image": (host: Host, sent: Sent) => seen(host, `/${image}?backend=gpu-1`, sent),
  "a backend's image": (host: Host, sent: Sent) => seen(host, `/backends/gpu-1/${image}`, sent),
  "a preview": (host: Host, sent: Sent) => seen(host, `/previews/${promptId}`, sent),
  "a call": (host: Host, sent: Sent) =>
    Effect.flatMap(host.poolClient({ headers: sent }), (comfy) => tried(comfy("GetQueue"))),
  "a backend's call": (host: Host, sent: Sent) =>
    Effect.flatMap(host.poolClient({ headers: sent }, rpcOf(gpu1)), (comfy) => tried(comfy("GetSystemStats"))),
  "the list of backends": (host: Host, sent: Sent) =>
    Effect.flatMap(host.control({ headers: sent }), (control) => tried(control("ListBackends"))),
  "a log": (host: Host, sent: Sent) =>
    Effect.flatMap(host.poolClient({ headers: sent }), (comfy) =>
      tried(Stream.runHead(comfy("SubscribeLogs", { backlog: true }).pipe(PoolRouting.withBackend("gpu-1"))))
    ),
  "a backend's log": (host: Host, sent: Sent) =>
    Effect.flatMap(host.poolClient({ headers: sent }, rpcOf(gpu1)), (comfy) =>
      tried(Stream.runHead(comfy("SubscribeLogs", { backlog: true })))
    ),
  "a drain": (host: Host, sent: Sent) =>
    Effect.flatMap(host.control({ headers: sent }), (control) => tried(control("DrainBackend", { backendId: gpu0 }))),
  "a circuit's reset": (host: Host, sent: Sent) =>
    Effect.flatMap(host.control({ headers: sent }), (control) => tried(control("ResetCircuit", { backendId: gpu0 })))
}

const media = ["an image", "a backend's image", "a preview"]
const calls = ["a call", "a backend's call"]
const logs = ["a log", "a backend's log"]
const administration = ["a drain", "a circuit's reset"]
const everything = Record.keys(doors)
const forUsers = [...media, ...calls, "the list of backends"]

// A host of two backends, the second of which has a log and shows a prompt.
const openAll = Effect.fnUntraced(function* (options: Partial<MultiHost.Options>) {
  const pool = yield* openPool([{}, {}])
  yield* Effect.forEach(pool.fakes, (fake) => fake.log("started\n"))
  yield* Stream.runDrain(
    PoolRouting.withBackend(pool.pool("Run", { workflow: workflow("KSampler"), promptId }), "gpu-1")
  )
  return yield* openPoolHost(pool, options)
})

// The doors that `sent` opens, each of the others being shut to it.
const openedBy = (host: Host, sent: Sent, absent: ReadonlyArray<string> = []) =>
  Effect.map(Effect.all(Record.map(doors, (knock) => knock(host, sent))), (states) => {
    assert.deepStrictEqual(Record.keys(Record.filter(states, (state) => state === "absent")), absent)
    assert.includeMembers(["open", "shut", "absent"], Record.values(states))
    return Record.keys(Record.filter(states, (state) => state === "open"))
  })

layer(Platform)("What opens a host of several ComfyUIs", (test) => {
  test.effect.each(protocols)("that has an admin token, over %s", (protocol) =>
    Effect.gen(function* () {
      const host = yield* openAll({ protocol, adminToken, cookieAuth: true, sessionPath: "/session" })
      assert.deepStrictEqual(yield* openedBy(host, bearer(token)), forUsers)
      assert.deepStrictEqual(yield* openedBy(host, yield* logIn(host, bearer(token))), forUsers)
      assert.deepStrictEqual(yield* openedBy(host, bearer(adminToken)), everything)
      assert.deepStrictEqual(yield* openedBy(host, yield* logIn(host, bearer(adminToken))), everything)
      assert.deepStrictEqual(yield* openedBy(host, {}), [])
    }).pipe(Effect.scoped)
  )

  test.effect.each<
    readonly [
      name: string,
      options: Partial<MultiHost.Options>,
      user: ReadonlyArray<string>,
      admin: ReadonlyArray<string>
    ]
  >([
    ["has no admin token", {}, everything, []],
    ["leaves out the cluster's procedures", { cluster: false }, [...media, ...calls, ...logs], []],
    [
      "leaves them out, and has an admin token",
      { cluster: false, adminToken },
      [...media, ...calls],
      [...media, ...calls, ...logs]
    ]
  ])("that %s", ([, options, user, admin]) =>
    Effect.gen(function* () {
      const host = yield* openAll(options)
      const absent = Array.some(user, (door) => door === "the list of backends")
        ? []
        : ["the list of backends", ...administration]
      assert.deepStrictEqual(yield* openedBy(host, bearer(token), absent), user)
      assert.deepStrictEqual(
        yield* openedBy(host, bearer(adminToken), Array.isReadonlyArrayNonEmpty(admin) ? absent : []),
        admin
      )
    }).pipe(Effect.scoped)
  )
})

layer(Platform)("A host of several ComfyUIs", (test) => {
  test.effect("does not start with its admin token where 0.0.12 had it, which would let users drain the pool", () =>
    Effect.gen(function* () {
      // @ts-expect-error a program without types is not told that `adminToken` moved
      const options: Partial<MultiHost.Options> = { cluster: { adminToken } }
      const died = yield* defectOf(openPoolHost(yield* openPool([{}]), options))
      assert.instanceOf(died, ComfyConnection.InvalidOption)
      assert.strictEqual(died.option, "cluster")
    }).pipe(Effect.scoped)
  )

  test.effect("tells nobody without its token which backends it has", () =>
    Effect.gen(function* () {
      const host = yield* openPoolHost(yield* openPool([{}, {}]))
      for (const id of [gpu0, gpu9]) {
        assert.strictEqual((yield* host.send("GET", `/backends/${id}/${image}`)).status, 401, id)
        const stranger = yield* host.client({}, rpcOf(id))
        const refused = yield* Effect.flip(stranger("GetSystemStats"))
        assert.instanceOf(refused, ComfyError.ComfyRequestError)
        assert.strictEqual(refused.status, 401, id)
        const asking = yield* host.poolClient({})
        const unasked = yield* Effect.flip(PoolRouting.withBackend(asking("GetSystemStats"), id))
        assert.isTrue(isRefused(unasked), id)
      }
      assert.strictEqual((yield* host.send("GET", `/backends/${gpu9}/${image}`, bearer(token))).status, 404)
      const known = yield* host.poolClient({ token }, rpcOf(gpu9))
      const unknown = yield* Effect.flip(known("GetSystemStats"))
      assert.instanceOf(unknown, PoolError.UnknownBackend)
      assert.strictEqual(unknown.backendId, gpu9)
    }).pipe(Effect.scoped)
  )

  test.effect.each(["/rpc", rpcOf(gpu0)])(
    "runs a workflow at %s for a page with nothing but its login, from an origin it lists",
    (path) =>
      Effect.gen(function* () {
        const host = yield* openPoolHost(yield* openPool([{}]), {
          cookieAuth: true,
          sessionPath: "/session",
          allowedOrigins: ["https://studio.example"]
        })
        const login = yield* logIn(host, bearer(token))
        const runFrom = (origin: string) =>
          Effect.gen(function* () {
            const comfy = yield* host.client({ headers: { ...login, origin } }, path)
            return ComfySchema.imagesOf(yield* ComfySchema.outputsOf(comfy("Run", { workflow: workflow("KSampler") })))
          })
        for (const origin of [host.rpc.origin, "https://studio.example"]) {
          assert.deepStrictEqual(yield* runFrom(origin), [{ ...FakeComfy.outputImage, backend: "gpu-0" }])
        }
        const refused = yield* Effect.flip(runFrom("https://evil.example"))
        assert.instanceOf(refused, ComfyError.ComfyRequestError)
        assert.strictEqual(refused.status, 403)
      }).pipe(Effect.scoped)
  )

  test.effect("takes a large upload from one who has only its admin token", () =>
    Effect.gen(function* () {
      const host = yield* openPoolHost(yield* openPool([{}]), { protocol: "http", adminToken })
      // More than a host reads of a call before it knows the caller.
      const image80KiB = new Uint8Array(80 * 1024)
      const comfy = yield* host.poolClient({ token: adminToken })
      const uploaded = yield* comfy("UploadImage", { image: image80KiB, filename: "large.png" })
      assert.strictEqual(uploaded.filename, "large.png")
    }).pipe(Effect.scoped)
  )

  test.effect.each(["/rpc", rpcOf(gpu0)])("reads answers of ComfyUI larger than what a caller may send at %s", (path) =>
    Effect.gen(function* () {
      // Node's client holds an answer to the limit that the host sets on a request.
      const pool = yield* openPool([{}], { http: NodeHttpClient.layerNodeHttp })
      const comfy = yield* (yield* openPoolHost(pool, { protocol: "http", maxBodySize: "1 KiB" })).poolClient(
        { token },
        path
      )
      assert.isAbove(Formatter.formatJson(yield* comfy("GetObjectInfo", {})).length, 1024)
    }).pipe(Effect.scoped)
  )
})
