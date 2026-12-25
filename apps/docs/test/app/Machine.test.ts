import { layer } from "@effect/vitest"
import { Deferred, Effect, Layer, Schema } from "effect"
import { KeyValueStore } from "effect/persistence"
import { AtomRegistry } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { ChooseGpu, Machine, RecallMachine, yoursIn } from "../../src/app/Machine.ts"
import { type CannotReach, Reach } from "../../src/comfy/Reach.ts"
import type { Server } from "../../src/comfy/Server.ts"
import { usual } from "../../src/data/Gpus.ts"
import { jsonOf } from "../../src/value/json.ts"

const address = "http://127.0.0.1:8188"
const server: Server = { address, version: "0.7.0", card: "RTX 4090", memory: 24, like: usual }

const Message = UiSchema.TaggedEnum({ ClickedCard: {} })

/** A page that recalls what was chosen in the last visit, and has a button for the card that is there already. */
const Page = Html.component({
  name: "Page",
  model: Schema.Null,
  message: Message,
  reads: { machine: Machine }
}).make({
  init: ($) => $.set(null).run(RecallMachine.make().pipe(Command.asNoop)),
  update: { ClickedCard: ($) => $.run(ChooseGpu.make({ gpu: usual }).pipe(Command.asNoop)) },
  view: (h) =>
    h.div.children(
      h.p.attr("role", "status").children(yoursIn(h.reads.machine) === undefined ? "A card" : "Yours"),
      h.button.on("click", Message.ClickedCard()).children("The card")
    )
})

const opened = Effect.fnUntraced(function* (reach: Reach["Service"]["reach"]) {
  const store = Layer.effectDiscard(
    Effect.gen(function* () {
      const kept = yield* KeyValueStore.KeyValueStore
      yield* kept.set("docs/machine", jsonOf({ gpu: usual, isYours: true, address }))
    })
  ).pipe(Layer.provideMerge(KeyValueStore.layerMemory), Layer.orDie)
  return yield* HtmlPlay.make(
    Page.pipe(
      Component.provide(
        Layer.mergeAll(RecallMachine.layer, ChooseGpu.layer).pipe(
          Layer.provide(Layer.succeed(Reach, Reach.of({ reach, asksFirst: () => Effect.succeed(false) }))),
          Layer.provide(store),
          Layer.provideMerge(AtomRegistry.layer)
        )
      )
    ),
    {}
  )
})

const status = HtmlLocator.role("status")

layer(TestHost.layer(), { buildPerTest: true })("the machine of the last visit", (it) => {
  it.effect("is someone's own ComfyUI once it answers", () =>
    Effect.gen(function* () {
      const play = yield* opened(() => Effect.succeed(server))
      yield* play.expect(status).toHaveText("Yours")
    })
  )

  it.effect("stays a card that someone picks before it answers, also the one that was there", () =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<Server, CannotReach>()
      const play = yield* opened(() => Deferred.await(answer))
      yield* play.click(HtmlLocator.role("button", { name: "The card" }))
      yield* Deferred.succeed(answer, server)
      yield* TestHost.settle
      yield* play.expect(status).toHaveText("A card")
    })
  )

  it.effect("doesn't take the page with it when something breaks", () =>
    Effect.gen(function* () {
      const play = yield* opened(() => Effect.die("no such file"))
      yield* TestHost.settle
      yield* play.expect(status).toHaveText("A card")
    })
  )
})
