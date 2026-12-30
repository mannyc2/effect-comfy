// @vitest-environment happy-dom
import {
  CancelQueued,
  ClearQueue,
  InterruptPrompt,
  LiveQueue,
  PromptProgress,
  SystemStats
} from "@effect-comfy/console-data"
import { fakeDataLayer, p1, p2, sampleQueue, sampleStats } from "@effect-comfy/console-data/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema, Stream, Struct } from "effect"
import { AsyncResult, Reactivity } from "effect/reactivity"
import { Component, Router } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { ComfyError, ComfySchema, PromptState } from "effect-comfy"
import { AppNoDeps, ConsoleMonitorNoDeps, ConsoleRoute } from "../src/index.ts"

const FakeData = fakeDataLayer()

// A ComfyUI that runs one prompt, and has no other.
const watch = (promptId: ComfySchema.PromptId) =>
  promptId === p1
    ? Stream.make(ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "3" }))
    : Stream.fail(new ComfyError.PromptNotFound({ promptId }))

describe("ConsoleMonitor web scene", () => {
  it.effect("renders queue, switches to system tab, and dispatches shared commands", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConsoleMonitorNoDeps, {})
      s.loaded("stats", sampleStats).loaded("queue", sampleQueue)

      s.expect(Locator.text("1 running, 1 pending")).toExist()
      s.expect(Locator.text("#1 p1")).toExist()
      s.expect(Locator.text("#2 p2")).toExist()

      // Switch to System tab.
      s.click(HtmlLocator.role("button", { name: "System" }))
        .expect(Locator.text("RTX 4090 (cuda): 18 GiB / 24 GiB free"))
        .toExist()

      // Back to Queue tab and issue Interrupt.
      s.click(HtmlLocator.role("button", { name: "Queue" }))
        .click(HtmlLocator.role("button", { name: "Interrupt" }))
        .expectExact(InterruptPrompt)
        .resolve(InterruptPrompt, undefined)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Interrupted running prompt Dismiss")

      // Cancel pending prompt and clear queue.
      s.click(HtmlLocator.role("button", { name: "Cancel" })).expectExact(CancelQueued)
      assert.deepStrictEqual(s.pending[0]?.command.args, { promptIds: [p2] })
      s.resolve(CancelQueued, undefined).expect(HtmlLocator.role("status")).toHaveText("Cancelled p2 Dismiss")

      s.click(HtmlLocator.role("button", { name: "Clear pending" }))
        .expectExact(ClearQueue)
        .resolve(ClearQueue, undefined)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Cleared pending queue Dismiss")
    })
  )
})

describe("ConsoleApp SSR and hydration", () => {
  it.effect("hydrates Queue and System routes with live query snapshots", () =>
    Effect.gen(function* () {
      const homeContext = yield* Layer.build(
        Layer.mergeAll(Router.memory({ routes: ConsoleRoute, url: ConsoleRoute.Home.href() }), FakeData).pipe(
          Layer.provideMerge(TestHost.layer())
        )
      )
      const home = yield* ssr(AppNoDeps, Router.props(ConsoleRoute)).pipe(Effect.provide(homeContext))
      assert.include(home.html, "1 running, 1 pending")
      assert.include(home.html, "#1 p1")
      assert.strictEqual(home.head.title, "ComfyUI Queue (2) · effect-comfy")
      assert.include(home.adopted, "/ConsoleApp/ConsoleMonitor[/]")

      const systemContext = yield* Layer.build(
        Layer.mergeAll(Router.memory({ routes: ConsoleRoute, url: ConsoleRoute.System.href() }), FakeData).pipe(
          Layer.provideMerge(TestHost.layer())
        )
      )
      const system = yield* ssr(AppNoDeps, Router.props(ConsoleRoute)).pipe(Effect.provide(systemContext))
      assert.include(system.html, "RTX 4090 (cuda): 18 GiB / 24 GiB free")
      assert.strictEqual(system.head.title, "ComfyUI System · effect-comfy")
      assert.include(system.adopted, "/ConsoleApp/ConsoleMonitor[/system]")
    })
  )

  it.effect("round-trips Schema.TaggedError query failures through SSR and hydration", () =>
    Effect.gen(function* () {
      const failingError = new ComfyError.ComfyRequestError({
        reason: new ComfyError.ErrorStatus({ status: 503, message: "Backend busy" })
      })
      const failingContext = yield* Layer.build(
        Layer.mergeAll(
          Reactivity.layer,
          SystemStats.toLayer(() => Effect.fail(failingError)),
          LiveQueue.toLayer(() => Stream.fail(failingError)),
          InterruptPrompt.toLayer(() => Effect.void),
          CancelQueued.toLayer(() => Effect.void),
          ClearQueue.toLayer(() => Effect.void)
        ).pipe(Layer.provideMerge(TestHost.layer()))
      )

      const rendered = yield* ssr(ConsoleMonitorNoDeps, { initialTab: "system" }).pipe(Effect.provide(failingContext))
      assert.include(rendered.html, "HTTP 503: Backend busy")
      assert.include(rendered.adopted, "/ConsoleMonitor")
    })
  )

  it.effect("renders a prompt as ComfyUI has it, and not one that ComfyUI does not have", () =>
    Effect.gen(function* () {
      const PromptCard = Html.component(
        Component.define({
          name: "PromptCard",
          props: Schema.Struct({ promptId: ComfySchema.PromptId }),
          model: Schema.Struct({}),
          message: Schema.Never,
          queries: { progress: { query: PromptProgress, args: ({ props }) => ({ promptId: props.promptId }) } }
        }).logic({ init: () => ({}), update: (model) => model })
      ).make({
        view: (h) =>
          AsyncResult.match(h.queries.progress, {
            onInitial: () => h.p("asking ComfyUI"),
            onFailure: () => h.p("no such prompt"),
            onSuccess: ({ value }) => h.p(`it is ${Struct.get(value, "_tag")}`)
          })
      })
      const context = yield* Layer.build(
        Layer.mergeAll(
          Reactivity.layer,
          PromptProgress.toLayer(({ promptId }) => PromptState.fold(watch(promptId)))
        ).pipe(Layer.provideMerge(TestHost.layer()))
      )
      const pageOf = (promptId: ComfySchema.PromptId) => ssr(PromptCard, { promptId }).pipe(Effect.provide(context))
      const running = yield* pageOf(p1)
      assert.include(running.html, "it is Running")
      assert.include(running.adopted, "/PromptCard")
      assert.include((yield* pageOf(p2)).html, "no such prompt")
    })
  )
})
