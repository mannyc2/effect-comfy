// @vitest-environment happy-dom
import { assert, describe, it, vi } from "@effect/vitest"
import { Array, Effect, Layer, Schema } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { PointInCode } from "../../src/viewer/PointInCode.ts"

const Message = UiSchema.TaggedEnum({ Pointed: { at: Schema.String }, Chose: {} })

const Page = Html.component({
  name: "Page",
  model: Schema.Struct({ chosen: Schema.String, told: Schema.Array(Schema.String) }),
  message: Message
}).make({
  init: () => ({ chosen: "", told: [] }),
  update: {
    Pointed: ($, { at }) => $.evolve({ told: Array.append($.model.told, at) }),
    Chose: ($) => $.evolve({ chosen: "3/seed" })
  },
  view: (h, { chosen, told }) =>
    h.main.children(
      h.pre
        .attr("data-chosen", chosen)
        .onMount(
          PointInCode().pipe(
            Mount.map(({ during, focus }) =>
              Message.Pointed({ at: `${focus?.node ?? "nothing"}.${focus?.input ?? ""} during "${during}"` })
            )
          )
        )
        .children(
          h.div
            .attrs({ "data-statement": "3" })
            .on("click", Message.Chose())
            .children(h.span.attrs({ id: "seed", "data-input": "seed" }).children("seed: 1")),
          h.div.attrs({ id: "prompt", "data-statement": "6" }).children("text")
        ),
      h.output.children(Array.join(told, ", "))
    )
})

const twoFrames = Effect.callback<void>((resume) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resume(Effect.void)))
})
const move = (id: string, clientX: number, pointerType = "mouse") =>
  Effect.andThen(
    Effect.sync(() =>
      document
        .getElementById(id)
        ?.dispatchEvent(new PointerEvent("pointermove", { clientX, clientY: 10, pointerType, bubbles: true }))
    ),
    twoFrames
  )
const told = () => document.querySelector("output")?.textContent

describe("the pointer over the code", () => {
  it.live("is told with what is chosen at that time, and not at all for what scrolls under it", () =>
    Effect.gen(function* () {
      const container = document.createElement("div")
      document.body.append(container)
      yield* Layer.build(BrowserHost.mount(Page, {}, container))
      yield* twoFrames

      yield* move("seed", 10, "touch")
      assert.strictEqual(told(), "")
      yield* move("seed", 10)
      assert.strictEqual(told(), '3.seed during ""')

      // A press forgets it, and what comes under the pointer then is nothing that someone points at.
      document.getElementById("seed")?.click()
      yield* twoFrames
      vi.spyOn(document, "elementFromPoint").mockReturnValue(document.getElementById("prompt"))
      document.dispatchEvent(new Event("scroll"))
      yield* twoFrames
      assert.strictEqual(told(), '3.seed during ""')
      yield* move("prompt", 60)
      assert.strictEqual(told(), '3.seed during "", 6. during "3/seed"')

      document.querySelector("pre")?.dispatchEvent(new PointerEvent("pointerleave"))
      yield* twoFrames
      assert.strictEqual(told(), '3.seed during "", 6. during "3/seed", nothing. during "3/seed"')
    }).pipe(Effect.scoped)
  )
})
