import { layer } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { NumberBox } from "../../src/ui/NumberBox.ts"
import { SearchField } from "../../src/ui/SearchField.ts"
import { TextBox } from "../../src/ui/TextBox.ts"
import { TextField } from "../../src/ui/TextField.ts"
import { button, open, sent } from "./page.ts"

const withSteps = (first: number) =>
  open(first, (h, { set, value }) =>
    NumberBox(h, { name: "Steps", value: Number(value), min: 1, max: 100, step: 2, onSet: set })
  )

layer(TestHost.layer(), { buildPerTest: true })("Type", (it) => {
  const address = HtmlLocator.role("textbox", { name: "Address" })

  it.effect("TextField keeps what was typed, its label and its note when something is wrong", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h, { say, set, value }) =>
        TextField(h, {
          key: "address",
          label: "Address",
          value: `${value}`,
          note: "ComfyUI prints it when it starts.",
          problem: value === "127" ? "This isn’t an address." : undefined,
          onType: set,
          onEnter: say("entered")
        })
      )
      yield* play.expect(address).toHaveAttribute("aria-invalid", false)
      yield* play.type(address, "127")
      yield* play.expect(address).toHaveValue("127")
      yield* play.expect(address).toHaveAttribute("aria-invalid", "true")
      yield* play.expect(Locator.className("textfield-problem")).toHaveText("This isn’t an address.")
      yield* play.expect(Locator.className("textfield-note")).toHaveText("ComfyUI prints it when it starts.")
      yield* play.type(address, "http://127.0.0.1:8188")
      yield* play.expect(address).toHaveAttribute("aria-invalid", false)
      yield* play.keydown(address, "Enter")
      yield* play.expect(sent).toHaveText("127, http://127.0.0.1:8188, entered")
    })
  )

  it.effect("TextField takes nothing while it is disabled, and has the focus of its sheet if it asks for it", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h, { set }) =>
        h.div(
          TextField(h, { key: "address", label: "Address", value: "", disabled: true, onType: set }),
          TextField(h, { key: "name", label: "Name", value: "", autofocus: true, onType: set })
        )
      )
      yield* play.expect(address).toBeDisabled()
      yield* play.expect(address).toHaveAttribute("autofocus", false)
      yield* play.expect(HtmlLocator.role("textbox", { name: "Name" })).toHaveAttribute("autofocus", "")
    })
  )

  const prompt = HtmlLocator.role("textbox", { name: "Prompt" })

  it.effect("TextBox sends its text, and Enter only where it means something", () =>
    Effect.gen(function* () {
      const play = yield* open("a cat", (h, { say, set, value }) =>
        TextBox(h, { name: "Prompt", value: `${value}`, onSet: set, onEnter: say("run") })
      )
      yield* play.expect(prompt).toHaveValue("a cat")
      yield* play.type(prompt, "a cat\non a wall")
      yield* play.expect(prompt).toHaveValue("a cat\non a wall")
      yield* play.keydown(prompt, "Enter")
      yield* play.expect(sent).toHaveText("a cat on a wall, run")
      // Shift with Enter is a new line, and an input method takes Enter for itself.
      yield* play.keydown(prompt, "Enter", { shift: true })
      yield* play.expectIgnored()
      yield* play.keydown(prompt, "Enter", { composing: true })
      yield* play.expectIgnored()
      yield* play.expect(sent).toHaveText("a cat on a wall, run")
    })
  )

  const steps = HtmlLocator.role("textbox", { name: "Steps" })

  it.effect("NumberBox goes by its step, with Shift by ten of them, and never past its ends", () =>
    Effect.gen(function* () {
      const play = yield* withSteps(21)
      yield* play.keydown(steps, "ArrowUp")
      yield* play.expect(steps).toHaveValue("23")
      yield* play.expect(button("Increase")).toHaveAttribute("aria-disabled", false)
      yield* play.keydown(steps, "ArrowDown")
      yield* play.expect(steps).toHaveValue("21")
      yield* play.keydown(steps, "ArrowUp", { shift: true })
      yield* play.expect(steps).toHaveValue("41")
      yield* play.keydown(steps, "End")
      yield* play.expect(steps).toHaveValue("100")
      yield* play.expect(button("Increase")).toHaveAttribute("aria-disabled", "true")
      yield* play.keydown(steps, "Home")
      yield* play.expect(steps).toHaveValue("1")
      yield* play.expect(button("Decrease")).toHaveAttribute("aria-disabled", "true")
      yield* play.expect(sent).toHaveText("23, 21, 41, 100, 1")
    })
  )

  it.effect("NumberBox sends a number that is typed, and nothing for what isn't one", () =>
    Effect.gen(function* () {
      const play = yield* withSteps(28)
      yield* play.type(steps, "30")
      yield* play.expect(sent).toHaveText("30")
      yield* play.type(steps, "")
      yield* play.expect(sent).toHaveText("30")
    })
  )

  it.effect("NumberBox shows all of a number, so that leaving it changes nothing", () =>
    Effect.gen(function* () {
      const play = yield* open(3.1000000000000005, (h, { say, set, value }) =>
        NumberBox(h, { name: "Steps", value: Number(value), step: 0.1, onSet: set, onEscape: say("escaped") })
      )
      yield* play.expect(steps).toHaveValue("3.1000000000000005")
      yield* play.focus(steps)
      yield* play.blur(steps)
      yield* play.keydown(steps, "Escape")
      yield* play.expect(sent).toHaveText("escaped")
    })
  )

  const search = HtmlLocator.role("searchbox", { name: "Find a name" })

  it.effect("SearchField is emptied by Escape and by its button", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h, { set, value }) =>
        SearchField(h, { name: "Find a name", placeholder: "A name", value: `${value}`, onType: set })
      )
      yield* play.expect(button("Empty the field")).toBeAbsent()
      yield* play.type(search, "ups")
      yield* play.keydown(search, "Escape")
      yield* play.expect(search).toHaveValue("")
      yield* play.type(search, "scale")
      yield* play.click(button("Empty the field"))
      yield* play.expect(search).toHaveValue("")
      yield* play.expect(sent).toHaveText("ups, , scale,")
    })
  )
})
