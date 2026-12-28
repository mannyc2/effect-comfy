/** `comfy serve` in front of several ComfyUIs, the flags that route a call to one, and `comfy backends`. */
import { assert, layer } from "@effect/vitest"
import { Array, Config, Effect, Fiber, Record, Result, Schedule, Schema, String } from "effect"
import { CliError } from "effect/cli"
import { Cookies, HttpClient, HttpClientRequest } from "effect/http"
import { TestClock } from "effect/testing"
import { RpcCli } from "effect-comfy/cli"
import { PoolSchema } from "effect-comfy/pool"
import { Samples } from "effect-comfy/testing"
import { InvalidHostConfig } from "../src/internal/hostConfig.ts"
import {
  anotherComfyUI,
  anotherComfyUIWith,
  comfy,
  folderOf,
  layerWith,
  nowhere,
  parsed,
  printed,
  refused,
  serve,
  until
} from "./comfy.ts"

const snapshotsIn = parsed(Schema.Array(PoolSchema.BackendSnapshot))

const listed = (caller: Readonly<Record<string, string>>) =>
  Effect.flatMap(comfy(["backends", "list-backends"], caller), ({ out }) => snapshotsIn(out))

const twoComfyUIs = Effect.gen(function* () {
  const a = yield* anotherComfyUI
  const b = yield* anotherComfyUI
  return {
    a,
    b,
    flags: ["--backend", `gpu-0=${a.address.href}`, "--backend", `gpu-1=${b.address.href}`],
    variable: `gpu-0=${a.address.href},gpu-1=${b.address.href}`,
    // Whether a text says where either is.
    isTold: (text: string) => String.includes(text, a.address.host) || String.includes(text, b.address.host),
    // Which of them was asked for a class, by the time `command` is done.
    asked: Effect.fnUntraced(function* <A, E, R>(command: Effect.Effect<A, E, R>) {
      yield* command
      return [yield* a.fake.classRequests, yield* b.fake.classRequests]
    })
  }
})

const json = (url: string) =>
  Effect.flatMap(HttpClient.HttpClient, (http) => Effect.flatMap(http.get(url), (answer) => answer.json))

// A command of `comfy backends` about one of them.
const on = (command: string, id: string) => ["backends", command, "--backend-id", id]

const admin = { COMFY_HOST_ADMIN_TOKEN: "admin" }
const askForKSampler = ["get-object-info", "--node-class", "KSampler"]

layer(layerWith({}), { buildPerTest: true })("comfy serve of several ComfyUIs", (it) => {
  it.effect("serves those of --backend, tells of neither address nor token, and reads no COMFYUI_URL", () =>
    Effect.gen(function* () {
      const { flags, isTold } = yield* twoComfyUIs
      const { caller, origin, said, url } = yield* serve([...flags, "--metrics"], {
        COMFYUI_URL: "not a url",
        ...admin
      })
      const lines = yield* said
      assert.include(lines, `comfy serve: RPC at ${url}`)
      assert.isFalse(isTold(Array.join(lines, "\n")))
      assert.deepStrictEqual(yield* json(`${origin}/healthz`), { status: "ok", backends: 2 })
      assert.deepStrictEqual(yield* json(`${origin}/readyz`), { status: "ready", ready: 2, total: 2 })
      assert.deepStrictEqual(
        Array.map(yield* listed(caller), ({ id }) => id),
        ["gpu-0", "gpu-1"]
      )

      // One call, for the metrics to count.
      yield* comfy(askForKSampler, caller)
      const metrics = yield* Effect.flatMap(HttpClient.HttpClient, (http) =>
        Effect.flatMap(http.get(`${origin}/metrics`), (answer) => answer.text)
      )
      assert.include(metrics, "comfy_host_routes_total")
      assert.include(metrics, "comfy_backend_healthy")
      assert.isFalse(isTold(metrics))
    })
  )

  it.effect("serves those of COMFY_BACKENDS", () =>
    Effect.gen(function* () {
      const { variable } = yield* twoComfyUIs
      const { caller } = yield* serve([], { COMFY_BACKENDS: variable })
      assert.lengthOf(yield* listed(caller), 2)
    })
  )

  it.effect("serves those of a file, with their weights and tags, by which --tags routes", () =>
    Effect.gen(function* () {
      const { a, asked, b } = yield* twoComfyUIs
      const at = yield* folderOf({
        "host.toml": `
          healthCheckIntervalSeconds = false

          [backends.gpu-0]
          url = "${a.address.href}"
          weight = 2
          tags = ["a100", "flux"]
          maxQueueDepth = 5
          user = "ann"

          [backends.gpu-1]
          url = "${b.address.href}"
          tags = ["4090", "sdxl"]
        `
      })
      const { caller } = yield* serve(["--config", at("host.toml")])
      assert.deepStrictEqual(
        Array.map(
          yield* listed(caller),
          ({ id, maxQueueDepth, tags, weight }) =>
            `${id}: ${weight}, ${Array.join(tags, " ")}, ${maxQueueDepth ?? "any"} waiting`
        ),
        ["gpu-0: 2, a100 flux, 5 waiting", "gpu-1: 1, 4090 sdxl, any waiting"]
      )
      yield* comfy(["list-workflows", "--backend", "gpu-0"], caller)
      assert.deepStrictEqual(yield* a.fake.users, ["ann"])
      assert.deepStrictEqual(yield* asked(comfy([...askForKSampler, "--tags", "4090,sdxl"], caller)), [
        [],
        ["KSampler"]
      ])
    })
  )

  it.effect("--backend gives a ComfyUI of a file another address, and leaves it the rest", () =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const at = yield* folderOf({
        "host.toml": '[backends.gpu-1]\nurl = "http://127.0.0.1:1"\ntags = ["flux"]\n'
      })
      const { caller } = yield* serve(["--config", at("host.toml"), ...flags])
      assert.deepStrictEqual(
        Array.map(yield* listed(caller), ({ id, tags }) => `${id}: ${Array.join(tags, " ")}`),
        ["gpu-0: ", "gpu-1: flux"]
      )
      yield* comfy([...askForKSampler, "--tags", "flux"], caller)
    })
  )

  // By what the host answers to someone without a token.
  it.effect.each<readonly [setting: string, flag: string, path: string, statuses: readonly [number, number]]>([
    ["healthEndpoints = false", "--health-endpoints", "/healthz", [404, 200]],
    ["metrics = true", "--no-metrics", "/metrics", [200, 404]],
    ["backendRoutes = false", "--backend-routes", "/backends/gpu-0/images/a.png", [404, 401]]
  ])("takes %s from a file, over which %s wins", ([setting, flag, path, statuses]) =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const args = ["--config", (yield* folderOf({ "host.toml": setting }))("host.toml"), ...flags]
      const answers = yield* Effect.forEach([args, [...args, flag]], (each) =>
        Effect.gen(function* () {
          const { origin, stop } = yield* serve(each)
          const http = yield* HttpClient.HttpClient
          const { status } = yield* http.get(`${origin}${path}`)
          yield* stop
          return status
        })
      )
      assert.deepStrictEqual(answers, [...statuses])
    })
  )

  it.effect.each<readonly [setting: string, flag: string, sharing: readonly [boolean, boolean]]>([
    ['routing = "round-robin"', "--routing=consistent-hash", [true, false]],
    ['routing = "consistent-hash"', "--routing=round-robin", [false, true]]
  ])("takes %s from a file, over which %s wins", ([setting, flag, sharing]) =>
    Effect.gen(function* () {
      const file = (yield* folderOf({ "host.toml": setting }))("host.toml")
      // Whether both are asked, of two calls with one key.
      const share = Effect.fnUntraced(function* (more: ReadonlyArray<string>) {
        const two = yield* twoComfyUIs
        const { caller } = yield* serve(["--config", file, ...two.flags, ...more])
        const call = comfy([...askForKSampler, "--affinity", "flux"], caller)
        return Array.every(yield* two.asked(Effect.repeat(call, { times: 1 })), (classes) => classes.length === 1)
      })
      assert.deepStrictEqual([yield* share([]), yield* share([flag])], [...sharing])
    })
  )

  it.effect.each<readonly [setting: string, flags: ReadonlyArray<string>, isAnswered: boolean]>([
    ['storage = "shared"', [], true],
    ['storage = "shared"', ["--storage", "local"], false],
    ['userdataBackend = "gpu-1"', [], true],
    ['userdataBackend = "gpu-1"', ["--userdata-backend", "gpu-0"], true],
    ["", [], false],
    ["", ["--storage", "shared"], true]
  ])("with %j and %j, whether it knows whose saved workflows are meant: %s", ([setting, more, isAnswered]) =>
    Effect.gen(function* () {
      const { a, b, flags } = yield* twoComfyUIs
      const file = (yield* folderOf({ "host.toml": setting }))("host.toml")
      const { caller } = yield* serve(["--config", file, ...flags, ...more])
      assert.strictEqual(Result.isSuccess(yield* Effect.result(comfy(["list-workflows"], caller))), isAnswered)
      const asked = [yield* a.fake.users, yield* b.fake.users]
      assert.lengthOf(Array.flatten(asked), isAnswered ? 1 : 0)
      if (String.includes(setting, "gpu-1")) {
        assert.lengthOf(asked[Array.isReadonlyArrayNonEmpty(more) ? 0 : 1] ?? [], 1)
      }
    })
  )

  it.effect("breaks the circuit of one that fails, unless a file or a flag says not to", () =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const file = ["--config", (yield* folderOf({ "host.toml": "circuitBreaker = false" }))("host.toml")]
      const shown = yield* Effect.forEach(
        [[], ["--no-circuit-breaker"], file, [...file, "--circuit-breaker"]],
        Effect.fnUntraced(function* (more) {
          const { caller, stop } = yield* serve([...flags, ...more])
          const all = yield* listed(caller)
          yield* stop
          return Array.every(all, ({ circuit }) => circuit !== undefined)
        })
      )
      assert.deepStrictEqual(shown, [true, false, false, true])
    })
  )

  it.effect.each<readonly [file: string, flags: ReadonlyArray<string>]>([
    ["", ["--capability-filter"]],
    ["capabilityFilter = true", []]
  ])("with %j and %j, a workflow goes where its classes are", ([setting, more]) =>
    Effect.gen(function* () {
      const lacking = yield* anotherComfyUIWith({ objectInfo: Record.remove(Samples.objectInfo, "KSampler") })
      const { b } = yield* twoComfyUIs
      const at = yield* folderOf({ "host.toml": setting, "fox.json": Samples.txt2img })
      const backends = ["--backend", `gpu-0=${lacking.address.href}`, "--backend", `gpu-1=${b.address.href}`]
      const { caller } = yield* serve(["--config", at("host.toml"), ...backends, ...more])
      yield* Effect.repeat(comfy(["run", at("fox.json")], caller), { times: 1 })
      assert.lengthOf(yield* b.fake.submittedWorkflows, 2)
    })
  )

  it.effect("keeps nothing on disk about the prompts of a single one, and warns of nothing", () =>
    Effect.gen(function* () {
      const { a } = yield* twoComfyUIs
      const { said } = yield* serve(["--backend", `gpu-0=${a.address.href}`])
      assert.notInclude(Array.join(yield* said, "\n"), "--prompt-directory")
    })
  )

  it.effect.each<
    readonly [
      what: string,
      by: (
        two: Effect.Success<typeof twoComfyUIs>
      ) => readonly [flags: ReadonlyArray<string>, variables: Readonly<Record<string, string>>]
    ]
  >([
    ["COMFY_BACKENDS", ({ variable }) => [[], { COMFY_BACKENDS: variable }]],
    ["--backend", ({ flags }) => [flags, {}]]
  ])("a file that names none goes with %s, and has them probed at once", ([, by]) =>
    Effect.gen(function* () {
      const at = yield* folderOf({
        "policy.toml": 'routing = "consistent-hash"\nhealthCheckIntervalSeconds = false\ninitialProbe = true\n'
      })
      const [flags, variables] = by(yield* twoComfyUIs)
      const { caller } = yield* serve(["--config", at("policy.toml"), ...flags], variables)
      const healthy = yield* listed(caller).pipe(
        Effect.map((all) => Array.filter(all, ({ health }) => PoolSchema.BackendHealth.guards.Healthy(health))),
        Effect.repeat({ until: (all) => all.length === 2, times: 100, schedule: Schedule.spaced("20 millis") }),
        TestClock.withLive
      )
      assert.lengthOf(healthy, 2)
    })
  )

  it.effect("takes the browser's settings from a file, whose origins --allowed-origin replaces", () =>
    Effect.gen(function* () {
      const { address } = yield* anotherComfyUI
      const [studio, other] = ["https://studio.example", "https://other.example"]
      const at = yield* folderOf({
        "host.toml": `
          cookieAuth = true
          sessionPath = "/session"
          allowedOrigins = ["${studio}"]
          healthCheckIntervalSeconds = false

          [backends.gpu-0]
          url = "${address.href}"
        `
      })
      const http = yield* HttpClient.HttpClient
      // Which pages the host answers with 403, for the session's cookie and no token.
      const shutOut = Effect.fnUntraced(function* (flags: ReadonlyArray<string>) {
        const { origin, stop } = yield* serve(["--config", at("host.toml"), ...flags])
        const { cookies } = yield* http.execute(
          HttpClientRequest.post(`${origin}/session`).pipe(
            HttpClientRequest.setHeaders({ origin, authorization: "Bearer chosen" })
          )
        )
        const cookie = Cookies.toCookieHeader(cookies)
        const pages = yield* Effect.filter([origin, studio, other], (page) =>
          Effect.map(
            http.execute(
              HttpClientRequest.get(`${origin}/rpc`).pipe(HttpClientRequest.setHeaders({ cookie, origin: page }))
            ),
            ({ status }) => status === 403
          )
        )
        yield* stop
        return pages
      })
      assert.deepStrictEqual(yield* shutOut([]), [other])
      assert.deepStrictEqual(yield* shutOut(["--allowed-origin", other]), [studio])
    })
  )

  const forSeveral: ReadonlyArray<readonly [flag: string, value?: string]> = [
    ["--routing", "round-robin"],
    ["--storage", "shared"],
    ["--userdata-backend", "gpu-0"],
    ["--circuit-breaker"],
    ["--backend-routes"],
    ["--cluster"],
    ["--metrics"],
    ["--capability-filter"],
    ["--prompt-directory", "memory"]
  ]
  const login = "secretuser:secretpass@internal-gpu.lan:8188"

  it.effect.each<
    readonly [
      what: string,
      args: ReadonlyArray<string>,
      variables: Readonly<Record<string, string>>,
      says: ReadonlyArray<string>
    ]
  >([
    ["an address that is not of the web", ["--backend", `gpu-0=ftp://${login}`], {}, ["gpu-0"]],
    ["an address without an id", ["--backend", `http://${login}/?mode=fast`], {}, ["--backend"]],
    ["the same in COMFY_BACKENDS", [], { COMFY_BACKENDS: `http://${login}/?mode=fast` }, ["COMFY_BACKENDS"]],
    [
      "an id given twice",
      ["--backend", "gpu-0=http://127.0.0.1:1", "--backend", "gpu-0=http://127.0.0.1:2"],
      {},
      ["gpu-0"]
    ],
    [
      "flags for several with one ComfyUI",
      Array.map(forSeveral, ([flag, value]) => (value === undefined ? flag : `${flag}=${value}`)),
      {},
      [
        `${Array.join(
          Array.map(forSeveral, ([flag]) => flag),
          ", "
        )} require multi-backend mode`
      ]
    ],
    [
      "a home for saved workflows that is none of them",
      ["--backend", "gpu-0=http://127.0.0.1:1", "--userdata-backend", "gpu-9"],
      {},
      ['userdata backend "gpu-9" is not in the configured pool']
    ]
  ])("refuses %s, and repeats no address", ([, args, variables, says]) =>
    Effect.gen(function* () {
      const { error } = yield* refused(["serve", ...args], { COMFY_HOST_TOKEN: "chosen", ...variables })
      assert.isTrue(Schema.is(InvalidHostConfig)(error) || error instanceof Config.ConfigError)
      const text = String.String(error)
      for (const each of says) {
        assert.include(text, each)
      }
      for (const secret of ["secretpass", "internal-gpu.lan", "[object Object]"]) {
        assert.notInclude(text, secret)
      }
    })
  )

  it.effect("refuses a file that names none, when nothing else does", () =>
    Effect.gen(function* () {
      const file = (yield* folderOf({ "host.toml": 'routing = "p2c"' }))("host.toml")
      const { error } = yield* refused(["serve", "--config", file], { COMFY_HOST_TOKEN: "chosen" })
      assert.instanceOf(error, InvalidHostConfig)
      assert.strictEqual(error.message, "at least one backend must be configured")
    })
  )

  it.effect("refuses an empty --prompt-directory", () =>
    Effect.gen(function* () {
      const { error } = yield* refused(["serve", "--backend", "gpu-0=http://127.0.0.1:1", "--prompt-directory", ""], {
        COMFY_HOST_TOKEN: "chosen"
      })
      assert.isTrue(CliError.isCliError(error))
    })
  )

  it.effect(
    "--no-cluster leaves the admin's procedures out, but still wants a good admin token, which guards the log",
    () =>
      Effect.gen(function* () {
        const { flags } = yield* twoComfyUIs
        const bad = yield* refused(["serve", ...flags, "--no-cluster"], {
          COMFY_HOST_TOKEN: "chosen",
          COMFY_HOST_ADMIN_TOKEN: " bad "
        })
        assert.instanceOf(bad.error, Config.ConfigError)
        const { caller } = yield* serve([...flags, "--no-cluster"], admin)
        assert.instanceOf(
          (yield* refused(["backends", "list-backends"], { ...caller, ...admin })).error,
          RpcCli.ProcedureFailed
        )
        yield* comfy(askForKSampler, caller)
      })
  )
})

layer(layerWith({}), { buildPerTest: true })("A caller of several ComfyUIs", (it) => {
  it.effect.each<readonly [args: ReadonlyArray<string>, variables: Readonly<Record<string, string>>]>([
    [["--backend", "gpu-1"], {}],
    [[], { COMFY_BACKEND: "gpu-1" }],
    [["--backend", "gpu-1"], { COMFY_BACKEND: "gpu-0" }]
  ])("%j with %j calls the one it names", ([args, variables]) =>
    Effect.gen(function* () {
      const { asked, flags } = yield* twoComfyUIs
      const { caller } = yield* serve(flags)
      assert.deepStrictEqual(yield* asked(comfy([...askForKSampler, ...args], { ...caller, ...variables })), [
        [],
        ["KSampler"]
      ])
    })
  )

  it.effect("compares its node classes with a file, which needs no backend", () =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const { caller } = yield* serve(flags)
      const file = (yield* folderOf({}))("nodes.ts")
      yield* comfy(["codegen", "--out", file])
      const { err } = yield* comfy(["codegen", "--out", file, "--check"], caller)
      // The host in the same process logs its requests here too.
      assert.include(err, `${file} matches the server's 9 node classes`)
    })
  )

  it.effect("--affinity goes by its key, and not by COMFY_BACKEND", () =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const { caller } = yield* serve([...flags, "--routing", "consistent-hash"])
      const elsewhere = { ...caller, COMFY_BACKEND: "gone" }
      yield* comfy([...askForKSampler, "--affinity", "ckpt:flux-dev"], elsewhere)
      assert.instanceOf((yield* refused(askForKSampler, elsewhere)).error, RpcCli.ProcedureFailed)
      assert.isTrue(CliError.isCliError((yield* refused([...askForKSampler, "--affinity", ""], caller)).error))
    })
  )

  it.effect.each(["wrong", ""])("is told when the host refuses its token: %j", (token) =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const { caller } = yield* serve(flags)
      const { err, error } = yield* refused(["get-system-stats"], { ...caller, COMFY_HOST_TOKEN: token })
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const text = Array.join(err, "\n")
      assert.include(text, "The ComfyUI host refused the token")
      assert.include(text, '"status": 401')
    })
  )

  it.effect("sends the admin token for ComfyUI's log alone", () =>
    Effect.gen(function* () {
      const { b, flags } = yield* twoComfyUIs
      const { caller, url } = yield* serve(flags, admin)
      yield* b.fake.log("held\n")
      const follow = ["subscribe-logs", "--backlog", "--backend", "gpu-1"]
      assert.instanceOf((yield* refused(follow, caller)).error, RpcCli.ProcedureFailed)
      yield* until("held", follow, { COMFY_HOST_URL: url, ...admin })

      yield* comfy(["list-model-folders"], { ...caller, ...admin })
      assert.instanceOf(
        (yield* refused(["list-model-folders"], { COMFY_HOST_URL: url, ...admin })).error,
        RpcCli.ProcedureFailed
      )
    })
  )
})

layer(layerWith({}), { buildPerTest: true })("comfy backends", (it) => {
  it.effect.each<readonly [what: string, tokens: Readonly<Record<string, string>>, isAnswered: boolean]>([
    ["the host's token", { COMFY_HOST_TOKEN: "chosen" }, true],
    ["the admin's alone", admin, true],
    [
      "the host's, whatever the admin's looks like",
      { COMFY_HOST_TOKEN: "chosen", COMFY_HOST_ADMIN_TOKEN: " bad " },
      true
    ],
    ["none", {}, false]
  ])("lists them for %s", ([, tokens, isAnswered]) =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const { url } = yield* serve(flags, admin)
      const answer = yield* Effect.result(listed({ COMFY_HOST_URL: url, ...tokens }))
      assert.strictEqual(Result.isSuccess(answer), isAnswered)
    })
  )

  it.effect("drains one and takes it back, for the admin who says --yes", () =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const { caller, origin, url } = yield* serve(flags, admin)
      const ready = json(`${origin}/readyz`)

      assert.instanceOf((yield* refused(on("drain-backend", "gpu-1"), {})).error, RpcCli.ConfirmationRequired)
      assert.instanceOf(
        (yield* refused([...on("drain-backend", "gpu-1"), "--yes"], caller)).error,
        RpcCli.ProcedureFailed
      )
      assert.deepStrictEqual(yield* ready, { status: "ready", ready: 2, total: 2 })

      const asAdmin = { COMFY_HOST_URL: url, ...admin }
      yield* comfy([...on("drain-backend", "gpu-1"), "--yes"], { ...caller, ...admin })
      assert.deepStrictEqual(yield* ready, { status: "ready", ready: 1, total: 2 })
      yield* comfy([...on("undrain-backend", "gpu-1"), "--yes"], asAdmin)
      assert.deepStrictEqual(yield* ready, { status: "ready", ready: 2, total: 2 })
      yield* comfy([...on("reset-circuit", "gpu-0"), "--yes"], asAdmin)
    })
  )

  it.effect.each<readonly [command: ReadonlyArray<string>]>([
    [["list-backends"]],
    [["drain-backend", "--backend-id", "gpu-1", "--yes"]]
  ])("%j says that it is the host that does not answer, not ComfyUI", ([command]) =>
    Effect.gen(function* () {
      const { err, error } = yield* refused(["backends", ...command], {
        ...nowhere,
        COMFY_HOST_URL: "ws://127.0.0.1:1/rpc",
        COMFY_HOST_TOKEN: "chosen"
      })
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const text = Array.join(err, "\n")
      assert.include(text, '"_tag": "RpcClientError"')
      assert.include(
        text,
        "Could not connect to the comfy serve host at ws://127.0.0.1:1/rpc. COMFY_HOST_URL names the host."
      )
      assert.notInclude(text, "ComfyUnreachable")
    })
  )

  it.effect.each<readonly [command: ReadonlyArray<string>]>([
    [["list-backends"]],
    [["drain-backend", "--backend-id", "gpu-1", "--yes"]]
  ])("%j says which host refused the token, and where the token comes from", ([command]) =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const { caller, url } = yield* serve(flags)
      const { err, error } = yield* refused(["backends", ...command], { ...caller, COMFY_HOST_TOKEN: "wrong" })
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const text = Array.join(err, "\n")
      assert.include(text, `The token was refused by the comfy serve host at ${url}. COMFY_HOST_TOKEN holds the token`)
      assert.notInclude(text, "Could not connect")
    })
  )

  it.effect("don't say that they could not connect when the host goes away in the middle", () =>
    Effect.gen(function* () {
      const { flags } = yield* twoComfyUIs
      const { caller, stop } = yield* serve(flags)
      const before = (yield* printed).out.length
      const watching = yield* Effect.forkChild(refused(["backends", "watch-backends"], caller))
      yield* printed.pipe(
        Effect.filterOrFail(({ out }) => out.length > before),
        Effect.retry({ times: 1000, schedule: Schedule.spaced("10 millis") }),
        TestClock.withLive
      )
      yield* stop
      const { err } = yield* Fiber.join(watching)
      const text = Array.join(err, "\n")
      assert.include(text, '"_tag": "RpcClientError"')
      assert.notInclude(text, "Could not connect")
    })
  )
})
