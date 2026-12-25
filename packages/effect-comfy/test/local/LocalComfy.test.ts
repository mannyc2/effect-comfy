import { NodeSocket } from "@effect/platform-node"
import { assert, describe, it } from "@effect/vitest"
import {
  Array,
  Cause,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Schedule,
  type Scope,
  String
} from "effect"
import type { HttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfyError } from "../../src/index.ts"
import { ifRunning } from "../../src/internal/ifRunning.ts"
import { LocalComfy, LocalError } from "../../src/local/index.ts"
import { loading } from "../../src/local/internal/addOn.ts"
import * as FakeMachine from "./FakeMachine.ts"

const image = LocalComfy.docker({ image: "comfyui" })

const on = <A, E>(
  options: Parameters<typeof FakeMachine.make>[0],
  test: (machine: FakeMachine.Machine) => Effect.Effect<A, E, HttpClient.HttpClient | LocalComfy.Platform | Scope.Scope>
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, machine } = yield* FakeMachine.make(options)
      return yield* Effect.provide(test(machine), yield* Layer.build(layer))
    })
  )

const connectionOf = <E, R>(layer: Layer.Layer<ComfyConnection.ComfyConnection, E, R>) =>
  Effect.map(Layer.build(Layer.provide(layer, NodeSocket.layerWebSocketConstructor)), (context) =>
    Context.get(context, ComfyConnection.ComfyConnection)
  )

const programs = (commands: ReadonlyArray<ReadonlyArray<string>>) =>
  Array.map(commands, (command) => Array.join(Array.take(command, 2), " "))

const failure = (reason: LocalError.ComfyNotStarted["reason"], log = "") =>
  new LocalError.ComfyNotStarted({ reason, port: 8188, log })

describe("LocalComfy.start", () => {
  it.live("starts ComfyUI, and uses it once it answers", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        assert.isTrue(yield* LocalComfy.start(image))
        assert.isFalse(yield* LocalComfy.start(image))
        assert.deepStrictEqual(programs(yield* machine.commands), ["docker run"])
      })
    )
  )

  it.live(
    "gives a container ComfyUI's port on this computer alone, its times, the add-on and what the caller says",
    () =>
      on({ command: '["python","main.py","--cpu"]' }, (machine) =>
        Effect.gen(function* () {
          const local = LocalComfy.docker({
            image: "comfyui",
            options: ["--gpus", "all"],
            port: 9000,
            stopAfter: "1 hour",
            unloadAfter: "90 seconds"
          })
          yield* LocalComfy.start(local)
          const command = Array.join(Option.getOrThrow(Array.head(yield* machine.commands)), " ")
          for (const part of [
            "--name effect-comfy-9000",
            "--publish 127.0.0.1:9000:8188",
            "--env EFFECT_COMFY_UNLOAD_AFTER=90",
            "--env EFFECT_COMFY_STOP_AFTER=3600",
            "/effect-comfy-bridge:/effect-comfy/effect-comfy-bridge:ro"
          ]) {
            assert.include(command, part)
          }
          assert.isTrue(
            String.endsWith(
              command,
              "--gpus all comfyui python main.py --cpu --listen 0.0.0.0 --port 8188 --extra-model-paths-config /effect-comfy/effect-comfy-bridge/on_demand/paths.yaml"
            )
          )
        })
      )
  )

  it.live("puts the arguments in the line when an image's command is one for a shell", () =>
    on({ command: '["/bin/sh","-c","cd /app && python main.py"]' }, (machine) =>
      Effect.gen(function* () {
        yield* LocalComfy.start(image)
        const command = Option.getOrThrow(Array.head(yield* machine.commands))
        assert.deepStrictEqual(Array.takeRight(command, 3), [
          "/bin/sh",
          "-c",
          "cd /app && python main.py --listen 0.0.0.0 --port 8188 --extra-model-paths-config /effect-comfy/effect-comfy-bridge/on_demand/paths.yaml"
        ])
      })
    )
  )

  it.live("waits for the ComfyUI that another program is starting", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        const other = yield* machine.startedElsewhere("on demand")
        const fiber = yield* Effect.forkChild(LocalComfy.start(image))
        yield* machine.waited
        assert.isUndefined(fiber.pollUnsafe())
        yield* other.ready
        yield* Fiber.join(fiber)
        assert.deepStrictEqual(yield* machine.commands, [])
      })
    )
  )

  it.effect("waits for a ComfyUI that is too busy to answer, and starts no other beside it", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        const other = yield* machine.startedElsewhere("on demand")
        yield* other.ready
        yield* machine.answering.close
        const fiber = yield* Effect.forkChild(LocalComfy.start(image))
        yield* TestClock.adjust("1 minute")
        assert.isUndefined(fiber.pollUnsafe())
        yield* machine.answering.open
        assert.isFalse(yield* Fiber.join(fiber))

        yield* machine.answering.close
        const second = yield* Effect.forkChild(Effect.flip(LocalComfy.start(image)))
        yield* TestClock.adjust("5 minutes")
        assert.deepStrictEqual(
          yield* Fiber.join(second),
          failure("TimedOut", '"docker logs effect-comfy-8188" shows its log')
        )
        assert.deepStrictEqual(yield* machine.commands, [])
      })
    )
  )

  it.live("starts the next ComfyUI when the one that answers is stopping", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* LocalComfy.start(image)
        yield* machine.waited
        yield* machine.stopping
        const fiber = yield* Effect.forkChild(LocalComfy.start(image))
        yield* machine.waited
        assert.isUndefined(fiber.pollUnsafe())
        yield* machine.end
        assert.isTrue(yield* Fiber.join(fiber))
        assert.deepStrictEqual(programs(yield* machine.commands), ["docker run", "docker container", "docker run"])
      })
    )
  )

  it.live("fails with ComfyUI's log when it ends before it answers", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* machine.next(1)
        const error = yield* Effect.flip(LocalComfy.start(image))
        assert.deepStrictEqual(error, failure("Ended", "the end of ComfyUI's log"))
        assert.include(error.message, "the end of ComfyUI's log")
        // The next try is not held up by what is left of it.
        yield* machine.next("on demand")
        assert.isTrue(yield* LocalComfy.start(image))
      })
    )
  )

  it.live("fails when ComfyUI takes too long, and leaves it to go on", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* machine.next("nothing")
        const slow = LocalComfy.docker({ image: "comfyui", startTimeout: "100 millis" })
        const error = yield* Effect.flip(LocalComfy.start(slow))
        assert.deepStrictEqual(error, failure("TimedOut", '"docker logs effect-comfy-8188" shows its log'))
        assert.deepStrictEqual(programs(yield* machine.commands), ["docker run"])
      })
    )
  )

  it.live("stops a ComfyUI again that started without the add-on, since nobody else would", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* machine.next("without the add-on")
        assert.deepStrictEqual(yield* Effect.flip(LocalComfy.start(image)), failure("WithoutAddOn"))
        assert.deepStrictEqual(programs(yield* machine.commands), ["docker run", "docker stop"])
      })
    )
  )

  it.live("does so too when the program that started it was ended before it answered", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        const other = yield* machine.startedElsewhere("without the add-on")
        yield* other.ready
        assert.deepStrictEqual(yield* Effect.flip(LocalComfy.start(image)), failure("WithoutAddOn"))
        assert.deepStrictEqual(programs(yield* machine.commands), ["docker stop"])
      })
    )
  )

  it.live("uses a ComfyUI without the add-on that was started some other way", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* machine.startedByHand("without the add-on")
        assert.isFalse(yield* LocalComfy.start(image))
        assert.deepStrictEqual(yield* machine.commands, [])
        assert.isFalse(yield* LocalComfy.stop(image))
      })
    )
  )

  it.live("fails when something else answers at the port", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        const other = yield* machine.startedElsewhere("something else")
        yield* other.ready
        assert.deepStrictEqual(yield* Effect.flip(LocalComfy.start(image)), failure("OtherServer"))
        assert.deepStrictEqual(yield* machine.commands, [])
      })
    )
  )

  it.live.each(["exited", "created"] as const)("refuses a container of its name that it did not make, %s", (state) =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* machine.foreign(state)
        const error = yield* Effect.flip(LocalComfy.start(image))
        assert.instanceOf(error, LocalError.LauncherFailed)
        assert.include(error.message, "effect-comfy-8188 that effect-comfy did not make")
        assert.deepStrictEqual(yield* machine.commands, [])
      })
    )
  )

  it.effect("waits for a container that another program has just made, and removes one that nobody starts", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* machine.created("50 seconds")
        const fiber = yield* Effect.forkChild(LocalComfy.start(image))
        yield* TestClock.adjust("5 seconds")
        assert.deepStrictEqual(yield* machine.commands, [])
        yield* TestClock.adjust("10 seconds")
        assert.isTrue(yield* Fiber.join(fiber))
        assert.deepStrictEqual(programs(yield* machine.commands), ["docker container", "docker run"])
      })
    )
  )

  it.live("removes the container it made when that cannot start", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* machine.portInUse
        const error = yield* Effect.flip(LocalComfy.start(image))
        assert.include(error.message, "port is already allocated")
        const [, removal = []] = yield* machine.commands
        assert.deepStrictEqual(removal, ["docker", "container", "rm", "--volumes", "c1"])
      })
    )
  )

  it.live("fails with what Docker says of an image that is not there", () =>
    on({}, () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(LocalComfy.start(LocalComfy.docker({ image: "missing" })))
        assert.include(error.message, "No such image: missing")
      })
    )
  )

  it.live("dies with InvalidOption for a time that is no time", () =>
    on({}, () =>
      Effect.gen(function* () {
        for (const time of [0, Duration.infinity]) {
          const exit = yield* Effect.exit(LocalComfy.start(LocalComfy.docker({ image: "comfyui", stopAfter: time })))
          assert.isTrue(Exit.isFailure(exit) && Predicate.isTagged(Cause.squash(exit.cause), "InvalidOption"))
        }
      })
    )
  )
})

describe("LocalComfy.folder", () => {
  const folder = LocalComfy.folder({ path: "/home/me/ComfyUI", args: ["--lowvram"] })

  it.live("runs ComfyUI with its folder's own Python", () =>
    on({ files: ["/home/me/ComfyUI/venv/bin/python"] }, (machine) =>
      Effect.gen(function* () {
        yield* LocalComfy.start(folder)
        const [python = "", starter = "", ...rest] = Option.getOrThrow(Array.head(yield* machine.commands))
        assert.strictEqual(python, "/home/me/ComfyUI/venv/bin/python")
        assert.isTrue(String.endsWith(starter, "/effect-comfy-bridge/on_demand/start.py"))
        assert.deepStrictEqual(Array.take(rest, 8), [
          "run",
          "8188",
          "/home/me/ComfyUI",
          "--listen",
          "127.0.0.1",
          "--port",
          "8188",
          "--lowvram"
        ])
        assert.include(yield* machine.env, { EFFECT_COMFY_UNLOAD_AFTER: "300", EFFECT_COMFY_STOP_AFTER: "1800" })
        yield* LocalComfy.stop(folder)
        assert.isTrue(yield* LocalComfy.start(folder))
      })
    )
  )

  it.live("falls back to python3, and takes the Python it is told", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* LocalComfy.stop(folder)
        yield* LocalComfy.stop(LocalComfy.folder({ path: "/home/me/ComfyUI", python: "/opt/python" }))
        assert.deepStrictEqual(
          Array.map(yield* machine.commands, ([python]) => python),
          ["python3", "/opt/python"]
        )
      })
    )
  )

  it.live("starts the next ComfyUI when the one that another program started is stopping", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        const other = yield* machine.startedElsewhere("on demand")
        yield* other.ready
        yield* machine.stopping
        const fiber = yield* Effect.forkChild(LocalComfy.start(folder))
        yield* machine.waited
        assert.isUndefined(fiber.pollUnsafe())
        yield* machine.end
        assert.isTrue(yield* Fiber.join(fiber))
        assert.lengthOf(yield* machine.commands, 2)
      })
    )
  )
})

describe("LocalComfy's layers", () => {
  it.live("layerLazy starts ComfyUI at the first call, once for calls at the same time", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        const { http } = yield* connectionOf(LocalComfy.layerLazy(image))
        assert.deepStrictEqual(yield* machine.commands, [])
        const answers = yield* Effect.all([http.get("/api/system_stats"), http.get("/api/system_stats")], {
          concurrency: 2
        })
        assert.deepStrictEqual(
          Array.map(answers, ({ status }) => status),
          [200, 200]
        )
        assert.deepStrictEqual(programs(yield* machine.commands), ["docker run"])
      }).pipe(Effect.scoped)
    )
  )

  it.live("layerLazy starts ComfyUI again for a call after it has stopped", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        const { http } = yield* connectionOf(
          LocalComfy.layerLazy(LocalComfy.docker({ image: "comfyui", stopAfter: "20 millis" }))
        )
        yield* http.get("/api/system_stats")
        yield* machine.end
        // An answer stands for a while, so a call right after the end can still fail.
        const answer = yield* Effect.retry(http.get("/api/system_stats"), {
          schedule: Schedule.spaced("5 millis"),
          times: 200
        })
        assert.strictEqual(answer.status, 200)
        assert.deepStrictEqual(programs(yield* machine.commands), ["docker run", "docker container", "docker run"])
      }).pipe(Effect.scoped)
    )
  )

  it.effect("layerLazy neither starts ComfyUI nor greets it for a call that only follows it", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        const { http } = yield* connectionOf(LocalComfy.layerLazy(image))
        const refused = yield* Effect.flip(ifRunning(http.get("/api/system_stats")))
        assert.isTrue(Predicate.isTagged(refused.reason, "TransportError"))
        assert.deepStrictEqual(yield* machine.commands, [])

        const starting = yield* Effect.forkChild(http.get("/api/system_stats"))
        yield* TestClock.adjust("1 second")
        yield* Fiber.join(starting)
        const greetings = yield* machine.greetings
        // Longer than one answer stands for.
        yield* TestClock.adjust("6 seconds")
        assert.strictEqual((yield* ifRunning(http.get("/api/system_stats"))).status, 200)
        assert.strictEqual(yield* machine.greetings, greetings)
        yield* http.get("/api/system_stats")
        assert.strictEqual(yield* machine.greetings, greetings + 1)
      }).pipe(Effect.scoped)
    )
  )

  it.live("layerLazy fails a call as unreachable when ComfyUI cannot start, and tries again at the next", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        const { events, http } = yield* connectionOf(LocalComfy.layerLazy(image))
        yield* machine.next(1)
        const refused = yield* Effect.flip(http.get("/api/system_stats"))
        assert.isTrue(Predicate.isTagged(refused.reason, "TransportError"))
        const error = yield* Effect.flip(events)
        assert.instanceOf(error.reason, ComfyError.ComfyUnreachable)
        yield* machine.next("on demand")
        assert.strictEqual((yield* http.get("/api/system_stats")).status, 200)
      }).pipe(Effect.scoped)
    )
  )

  it.live("layer fails with the reason when ComfyUI cannot start", () =>
    on({}, (machine) =>
      Effect.gen(function* () {
        yield* machine.next(1)
        const error = yield* Effect.flip(connectionOf(LocalComfy.layer(image)))
        assert.deepStrictEqual(error, failure("Ended", "the end of ComfyUI's log"))
      }).pipe(Effect.scoped)
    )
  )
})

describe("the arguments that have ComfyUI load the add-on", () => {
  const paths = ["--extra-model-paths-config", "/a/on_demand/paths.yaml"]

  it("come after the caller's", () => {
    assert.deepStrictEqual(loading(["--cpu"], "/a"), ["--cpu", ...paths])
  })

  it("let the add-on in where all others are kept out", () => {
    const name = "effect-comfy-bridge"
    assert.deepStrictEqual(loading(["--disable-all-custom-nodes"], "/a"), [
      "--disable-all-custom-nodes",
      "--whitelist-custom-nodes",
      name,
      ...paths
    ])
    assert.deepStrictEqual(loading(["--disable-all-custom-nodes", "--whitelist-custom-nodes", "mine"], "/a"), [
      "--disable-all-custom-nodes",
      "--whitelist-custom-nodes",
      name,
      "mine",
      ...paths
    ])
  })
})
