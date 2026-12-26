/**
 * What a host of several ComfyUIs keeps to itself: where they are, its token,
 * and the paths in Python's tracebacks.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Cause, Effect, Formatter, Option, Redacted, Schedule, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyError, ComfyEvents } from "../../src/index.ts"
import { HostObservability } from "../../src/host/index.ts"
import { PoolRouting } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { bearer, openPoolHost, rpcOf } from "../hosts.ts"
import { answers, down, only, up } from "../network.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"

const login = bearer(FakeComfy.token)
const failing = PoolRouting.withBackend("gpu-1")
const traceback = ['  File "/srv/comfyui/custom_nodes/x.py", line 42, in validate\n']

const firstCustom = <E>(events: Stream.Stream<ComfyEvents.ServerEvent, E>) =>
  Stream.runHead(Stream.filter(events, (event) => ComfyEvents.ServerEvent.guards.Other(event)))

layer(Platform)("A host of several ComfyUIs", (test) => {
  test.effect("says neither where they are nor its token, also when one is down", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}])
      const host = yield* openPoolHost(pool, {}, { pages: HostObservability.layerPrometheus() })
      yield* pool.reach(gpu1, down)
      const comfy = yield* host.typedClient()
      const control = yield* host.control()
      const error = yield* Effect.flip(failing(comfy("GetSystemStats")))
      const queued = yield* Effect.flip(failing(comfy("QueuePrompt", { workflow: workflow("KSampler") })))
      const image = yield* host.send("GET", `/backends/gpu-1/images/${FakeComfy.outputImage.filename}`, login)
      assert.strictEqual(image.status, 502)
      const pages = yield* Effect.forEach(["/healthz", "/readyz", "/metrics"], (path) =>
        Effect.flatMap(host.send("GET", path), (page) => page.text)
      )
      const said = [
        ...Array.flatMap([error, queued], (each) => [
          each.message,
          Formatter.format(each),
          Cause.pretty(Cause.fail(each))
        ]),
        yield* image.text,
        ...pages,
        Formatter.format(yield* control("ListBackends")),
        Formatter.format(yield* control("GetClusterSystemStats"))
      ]
      const secrets = [
        ...Array.map(pool.specs, ({ connection }) => connection.baseUrl.host),
        Redacted.value(FakeComfy.token)
      ]
      for (const secret of secrets) {
        assert.notInclude(Array.join(said, "\n"), secret)
      }
    }).pipe(Effect.scoped)
  )

  test.effect.each(["/rpc", rpcOf(gpu0)])("drops the tracebacks from why ComfyUI refused a workflow at %s", (path) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}])
      const refusal = {
        error: {
          type: "prompt_outputs_failed_validation",
          message: "Prompt outputs failed validation",
          details: "",
          extra_info: { exception_type: "ValueError", traceback }
        },
        node_errors: {
          "3": {
            class_type: "KSampler",
            dependent_outputs: ["9"],
            errors: [
              {
                type: "exception_during_inner_validation",
                message: "Exception when validating inner node",
                details: "seed: invalid",
                // One where ComfyUI puts it, and one under a key that a custom node chose.
                extra_info: { input_name: "seed", traceback, cause: { kind: "lookup", traceback } }
              }
            ]
          }
        }
      }
      yield* pool.reach(gpu0, { ...up, http: only("/api/prompt", answers(refusal, 400)) })
      const comfy = yield* (yield* openPoolHost(pool)).typedClient({ token: FakeComfy.token }, path)
      const error = yield* Effect.flip(comfy("QueuePrompt", { workflow: workflow("KSampler") }))
      assert.instanceOf(error, ComfyError.PromptValidationError)
      assert.deepStrictEqual(error.extraInfo, { exceptionType: "ValueError" })
      assert.deepStrictEqual(error.nodeErrors, {
        "3": {
          classType: "KSampler",
          dependentOutputs: ["9"],
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "seed: invalid",
              extraInfo: { inputName: "seed", cause: { kind: "lookup" } }
            }
          ]
        }
      })
    }).pipe(Effect.scoped)
  )

  test.effect("drops them from the messages of custom nodes, wherever they are followed", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}])
      const host = yield* openPoolHost(pool)
      const { token } = FakeComfy
      const control = yield* host.control()
      yield* Effect.forkScoped(
        Effect.forEach(pool.fakes, (fake) => fake.send("x.failed", { error: "boom", traceback })).pipe(
          Effect.repeat(Schedule.spaced("20 millis")),
          TestClock.withLive
        )
      )
      const custom = [
        yield* firstCustom((yield* host.typedClient())("Events", {})),
        yield* firstCustom((yield* host.client({ token }, rpcOf(gpu0)))("Events", {})),
        yield* firstCustom(Stream.map(control("ClusterEvents", {}), ({ event }) => event))
      ]
      const expected = ComfyEvents.ServerEvent.cases.Other.make({ type: "x.failed", data: { error: "boom" } })
      assert.deepStrictEqual(custom, Array.replicate(Option.some(expected), 3))
    }).pipe(Effect.scoped)
  )
})
