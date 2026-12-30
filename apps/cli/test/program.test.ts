/** The `comfy` program itself, `src/main.ts` on Node, as a shell or an MCP client starts it: its streams, its signals and its exit code. */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Path,
  Queue,
  Record,
  Schedule,
  Schema,
  Stream,
  String
} from "effect"
import { HttpServer } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import { RunRecord, RunRecords } from "effect-comfy/records"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { TestRunner } from "vitest"
import { ephemeralLoopbackServer } from "./nodeServer.ts"

// A prompt takes 50 steps of a second each, on the test's clock.
const slow = FakeComfy.Outcome.cases.Succeed.make({
  progress: { "3": Array.makeBy(50, (value) => ({ value, max: 50, takes: Duration.seconds(1) })) }
})

const Env = FakeComfy.layerWith({ onPrompt: () => Effect.succeed(slow) }).pipe(
  Layer.provideMerge(Layer.mergeAll(ephemeralLoopbackServer(), NodeSocket.layerWebSocketConstructor)),
  Layer.provideMerge(NodeServices.layer)
)

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// Starts `script` in a new folder with these JSON files. In it, `$comfy` is the program, and its records go to `records`.
const start = Effect.fnUntraced(function* (options: {
  readonly script: string
  readonly files?: Readonly<Record<string, unknown>>
  readonly env?: Readonly<Record<string, string>>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { address } = yield* HttpServer.HttpServer
  const folder = yield* fs.makeTempDirectoryScoped()
  yield* Effect.forEach(
    Record.toEntries(options.files ?? {}),
    ([name, content]) => Effect.flatMap(toJson(content), (text) => fs.writeFileString(path.join(folder, name), text)),
    { discard: true }
  )
  const main = yield* path.fromFileUrl(new URL("../src/main.ts", import.meta.url))
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* spawner.spawn(
    ChildProcess.make("sh", ["-c", options.script], {
      cwd: folder,
      env: {
        comfy: `node --conditions=@effect-comfy/source ${main}`,
        COMFYUI_URL: HttpServer.formatAddress(address),
        COMFY_HOST_URL: undefined,
        COMFY_LOCAL: undefined,
        COMFY_RECORD_DIR: path.join(folder, "records"),
        ...options.env
      },
      extendEnv: true,
      forceKillAfter: "5 seconds"
    })
  )
  return { child, records: RunRecords.layerWith({ directory: path.join(folder, "records") }) }
})

// What a script writes to each of its streams, and the code it ends with.
const ran = Effect.fnUntraced(function* (options: Parameters<typeof start>[0]) {
  // Linux has a disk that is always full. Where there is none, as on macOS, a test that writes to it is skipped.
  const fs = yield* FileSystem.FileSystem
  if (String.includes(options.script, "/dev/full") && !(yield* fs.exists("/dev/full"))) {
    TestRunner.getCurrentTest()?.context.skip("there is no /dev/full here")
  }
  const { child } = yield* start(options)
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      Stream.mkString(Stream.decodeText(child.stderr)),
      child.exitCode
    ],
    { concurrency: "unbounded" }
  )
  return { stdout, stderr, exitCode }
})

layer(Env)("comfy", (it) => {
  it.effect.each<readonly [what: string, script: string, says: RegExp, env?: Readonly<Record<string, string>>]>([
    ["an address that is none", "$comfy get-queue", /Expected a valid URL string/, { COMFYUI_URL: "127.0.0.1:8188" }],
    ["the same for an MCP server", "$comfy mcp", /Expected a valid URL string/, { COMFYUI_URL: "127.0.0.1:8188" }],
    ["a workflow file that is missing", "$comfy run missing.json", /missing\.json/]
  ])("says what is wrong on stderr alone, and once: %s", ([, script, says, env = {}]) =>
    Effect.gen(function* () {
      const { exitCode, stderr, stdout } = yield* ran({ script, env })
      assert.strictEqual(stdout, "")
      assert.match(stderr, says)
      assert.strictEqual(Array.length(Array.fromIterable(String.matchAll(stderr, /ERROR/g))), 1)
      assert.strictEqual(exitCode, 1)
    })
  )

  it.effect.each<readonly [what: string, script: string, says: RegExp]>([
    [
      "the folder for a run's images",
      "mkdir -m 555 locked && $comfy run ok.json --out locked/today",
      /^ERROR\n {2}comfy: \S+locked\/today: Permission denied$/
    ],
    [
      "a picture, on a full disk",
      "$comfy upload-image ok.json > /dev/null && $comfy get-image ok.json --type input --out /dev/full",
      /^ERROR\n {2}comfy: \/dev\/full: ENOSPC: no space left on device, write$/
    ],
    [
      "a picture that it may not read",
      "chmod 000 ok.json && $comfy upload-image ok.json",
      /^ERROR\n {2}comfy: \S+ok\.json: Permission denied$/
    ],
    [
      "what it prints, on a full disk",
      "$comfy convert ok.json > /dev/full",
      /^ERROR\n {2}comfy: stdout: ENOSPC: no space left on device, write$/
    ],
    [
      "the same for a longer text",
      "$comfy to-ts ok.json --object-info nodes.json > /dev/full",
      /^ERROR\n {2}comfy: stdout: ENOSPC: no space left on device, write$/
    ]
  ])("says in one line what it could not do with a file: %s", ([, script, says]) =>
    Effect.gen(function* () {
      const { exitCode, stderr, stdout } = yield* ran({
        script,
        files: { "ok.json": Samples.txt2img, "nodes.json": Samples.objectInfo }
      })
      assert.match(String.trim(stderr), says)
      assert.deepStrictEqual([stdout, exitCode], ["", 1])
    })
  )

  it.effect("ends well when nobody reads what it printed before it ended", () =>
    Effect.gen(function* () {
      const script = "{ $comfy convert ok.json; echo $? >&2; } | true"
      const { stderr } = yield* ran({ script, files: { "ok.json": Samples.txt2img } })
      assert.strictEqual(stderr, "0\n")
    })
  )

  // Runs a script that starts a prompt, and does `then` once it has written a line to stderr. ComfyUI goes on with
  // the prompt meanwhile, so that `comfy` has more to print: what the script writes after that line, the code it ends
  // with, what ComfyUI is asked to interrupt, and what the run's record says.
  const stopped = Effect.fnUntraced(function* <E>(
    script: string,
    then: (child: ChildProcessSpawner.ChildProcessHandle) => Effect.Effect<void, E>
  ) {
    const fake = yield* FakeComfy.Fake
    const before = Array.length(yield* fake.posted("/interrupt"))
    const { child, records } = yield* start({ script, files: { "slow.json": Samples.txt2img } })
    const lines = yield* Stream.toQueue(Stream.splitLines(Stream.decodeText(child.stderr)), { capacity: "unbounded" })
    yield* Queue.take(lines)
    yield* then(child)
    const goesOn = TestClock.testClockWith((clock) =>
      TestClock.withLive(Effect.repeat(clock.adjust("1 second"), Schedule.spaced("50 millis")))
    )
    const exitCode = yield* Effect.raceFirst(child.exitCode, Effect.andThen(goesOn, Effect.never))
    const kept = yield* Context.get(yield* Layer.build(records), RunRecords.RunRecords).recent(10)
    const now = yield* DateTime.now
    return {
      said: Array.fromIterable(yield* Queue.collect(lines)),
      exitCode,
      interrupts: Array.length(yield* fake.posted("/interrupt")) - before,
      runs: Array.map(Array.getSuccesses(Array.map(kept, ({ record }) => record)), (record) =>
        RunRecord.statusOf(record, now)
      )
    }
  })

  it.effect("stops the prompt it runs on Ctrl-C", () =>
    Effect.gen(function* () {
      const { exitCode, interrupts, runs } = yield* stopped("exec $comfy run slow.json >&2", (child) =>
        child.kill({ killSignal: "SIGINT" })
      )
      assert.strictEqual(exitCode, 130)
      assert.strictEqual(interrupts, 1)
      assert.deepStrictEqual(runs, ["stopped"])
    })
  )

  it.effect("stops it as well once nobody reads its output", () =>
    Effect.gen(function* () {
      // `head` ends once it has a line, and with it the pipe that `comfy` writes to.
      const script = "{ $comfy run slow.json; echo ended $? >&2; } | head -1 >&2"
      const { interrupts, runs, said } = yield* stopped(script, () => Effect.void)
      assert.deepStrictEqual(said, ["ended 130"])
      assert.strictEqual(interrupts, 1)
      assert.deepStrictEqual(runs, ["stopped"])
    })
  )
})
