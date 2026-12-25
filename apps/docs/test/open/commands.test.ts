import { layer } from "@effect/vitest"
import { Effect, Layer, Option, Ref, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { GetOpened, TakeFile } from "../../src/open/commands.ts"
import { CannotRead } from "../../src/open/files.ts"
import { NotHere, Opener } from "../../src/open/Opener.ts"

const Message = UiSchema.TaggedEnum({ Dropped: {}, Done: {} })

/** The page of a file, which someone can also drop on it. */
const Page = Html.component({
  name: "Page",
  model: Schema.Null,
  message: Message,
  queries: { page: { query: GetOpened, args: () => ({ id: "poster" }) } }
}).make({
  init: () => null,
  update: {
    Dropped: ($) =>
      $.run(
        TakeFile.make({ file: new File(["{}"], "poster.json"), isOnDisk: true }).pipe(
          Command.match({ onSuccess: () => Message.Done(), onFailure: () => Message.Done() })
        )
      ),
    Done: ($) => $.model
  },
  view: (h) =>
    h.div.children(
      h.p.attr("role", "status").children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => "Reading",
          onFailure: (result) =>
            Option.match(AsyncResult.error(result), { onNone: () => "Broken", onSome: ({ _tag }) => _tag }),
          onSuccess: () => "Shown"
        })
      ),
      h.button.on("click", Message.Dropped()).children("Drop it")
    )
})

layer(TestHost.layer(), { buildPerTest: true })("an opened workflow", (it) => {
  it.effect("is asked for again once someone opens the file that wasn't there", () =>
    Effect.gen(function* () {
      const isThere = yield* Ref.make(false)
      const opener = Layer.succeed(
        Opener,
        Opener.of({
          take: () => Effect.andThen(Ref.set(isThere, true), Effect.fail(new CannotRead({ reason: "No card here" }))),
          page: (id) =>
            Effect.flatMap(Ref.get(isThere), (is) =>
              Effect.fail(is ? new CannotRead({ reason: "It is there now" }) : new NotHere({ id }))
            ),
          draw: () => Effect.never,
          write: () => Effect.never,
          cards: Effect.succeed([]),
          forget: () => Effect.void
        })
      )
      const play = yield* HtmlPlay.make(
        Page.pipe(Component.provide(Layer.provide(Layer.merge(GetOpened.layer, TakeFile.layer), opener))),
        {}
      )
      yield* play.expect(HtmlLocator.role("status")).toHaveText("NotHere")
      yield* play.click(HtmlLocator.role("button", { name: "Drop it" }))
      yield* play.expect(HtmlLocator.role("status")).toHaveText("CannotRead")
    })
  )
})
