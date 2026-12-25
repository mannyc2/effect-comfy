// @vitest-environment happy-dom
/** What the server wrote into a field is still there when the browser has taken over the page. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ssr } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { Choice } from "../../src/ui/Choice.ts"
import { NumberBox } from "../../src/ui/NumberBox.ts"
import { OnOff } from "../../src/ui/OnOff.ts"
import { Pick } from "../../src/ui/Pick.ts"
import { SearchField } from "../../src/ui/SearchField.ts"
import { Segments } from "../../src/ui/Segments.ts"
import { TextBox } from "../../src/ui/TextBox.ts"
import { TextField } from "../../src/ui/TextField.ts"
import { Ways } from "../../src/ui/Ways.ts"

const Message = UiSchema.TaggedEnum({ Changed: { to: Schema.String } })
const changed = (to: string | number | boolean) => Message.Changed({ to: `${to}` })
const gpus = [
  { value: "rtx-4070", label: "RTX 4070" },
  { value: "a100", label: "A100" }
]

const Fields = Html.component({
  name: "Fields",
  model: Schema.Struct({ changes: Schema.Array(Schema.String) }),
  message: Message
}).make({
  init: () => ({ changes: [] }),
  update: { Changed: ($, { to }) => $.evolve({ changes: Array.append($.model.changes, to) }) },
  view: (h, { changes }) => {
    const picked = { Picked: ({ value }: { readonly value: string }) => changed(value) }
    return h.div(
      TextBox(h, { name: "Prompt", value: "a lighthouse\nin a storm", onSet: (each) => changed(each) }),
      TextField(h, {
        key: "address",
        label: "Address",
        value: "http://127.0.0.1:8188",
        onType: (each) => changed(each)
      }),
      SearchField(h, { name: "Find", placeholder: "A name", value: "upscale", onType: (each) => changed(each) }),
      NumberBox(h, { name: "Steps", value: 28, onSet: (each) => changed(each) }),
      Choice(h, {
        key: "choice",
        props: { name: "GPU", look: "field", value: "a100", options: gpus },
        onEmit: picked
      }),
      Pick(h, { key: "pick", props: { name: "Sampler", value: "a100", options: gpus }, onEmit: picked }),
      OnOff(h, { label: "Show its notes", on: true, onSet: (each) => changed(each) }),
      Ways(h, { key: "ways", asks: "Where?", value: "a100", items: gpus, onPick: (each) => changed(each) }),
      Segments(h, { name: "Shown as", value: "a100", items: gpus, onPick: (each) => changed(each) }),
      h.output.children(Array.join(changes, ", "))
    )
  }
})

/** As a page of the site, whose services are there only after a moment. */
const Waiting = Fields.pipe(
  Component.provide(
    Layer.effectDiscard(Effect.callback<void>((resume) => void setImmediate(() => resume(Effect.void))))
  )
)

const held = {
  Prompt: "a lighthouse\nin a storm",
  Address: "http://127.0.0.1:8188",
  Find: "upscale",
  Steps: "28",
  GPU: "A100",
  Sampler: "A100",
  "Show its notes": "true",
  Where: "A100",
  "Shown as": "A100"
}

const textIn = (page: Element, selector: string): string => page.querySelector(selector)?.textContent ?? ""
const valueIn = (page: Element, selector: string): string => {
  const field = page.querySelector(selector)
  return field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : ""
}

const read = (page: Element): typeof held => ({
  Prompt: valueIn(page, "textarea"),
  Address: valueIn(page, ".textfield input"),
  Find: valueIn(page, "[type=search]"),
  Steps: valueIn(page, ".number-input"),
  GPU: textIn(page, ".choice-field .choice-value"),
  Sampler: textIn(page, ".choice-word .choice-value"),
  "Show its notes": page.querySelector(".onoff-track")?.getAttribute("aria-checked") ?? "",
  Where: textIn(page, ".way[aria-checked=true] .way-name"),
  "Shown as": textIn(page, ".segment[aria-pressed=true]")
})

layer(TestHost.layer(), { buildPerTest: true })("a page from the server", (it) => {
  it.effect.each([
    ["at once", Fields],
    ["when its services are there", Waiting]
  ] as const)("keeps what the fields hold, %s", ([, Page]) =>
    Effect.gen(function* () {
      const { container } = yield* ssr(Page, {})
      yield* TestHost.settle
      assert.deepStrictEqual(read(container), held)
      // Nobody typed, so nothing says so.
      assert.strictEqual(textIn(container, "output"), "")
    }).pipe(Effect.scoped)
  )

  it.effect("keeps the focus in a field that its cross empties", () =>
    Effect.gen(function* () {
      const { container } = yield* ssr(Fields, {})
      yield* TestHost.settle
      const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
      container.querySelector(".search-clear")?.dispatchEvent(press)
      assert.isTrue(press.defaultPrevented)
    }).pipe(Effect.scoped)
  )
})
