import { layer } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Bars } from "../../src/ui/Bars.ts"
import { Choice } from "../../src/ui/Choice.ts"
import { OnOff } from "../../src/ui/OnOff.ts"
import { Pick } from "../../src/ui/Pick.ts"
import { Segments } from "../../src/ui/Segments.ts"
import { Ways } from "../../src/ui/Ways.ts"
import { button, open, sent } from "./page.ts"

const gpus = [
  { value: "rtx-4070", label: "RTX 4070", note: "12 GB" },
  { value: "rtx-4090", label: "RTX 4090", note: "24 GB" },
  { value: "a100", label: "A100", note: "80 GB" }
]
const option = (name: string | RegExp) => HtmlLocator.role("option", { name })

const withChoice = (look: "word" | "code" | "button" | "field") =>
  open("rtx-4070", (h, { set, value }) =>
    Choice(h, {
      key: "gpu",
      props: { name: "Your GPU", look, value: `${value}`, options: gpus },
      onEmit: { Picked: (picked) => set(picked.value) }
    })
  )

const radio = (name: RegExp) => HtmlLocator.role("radio", { name })

layer(TestHost.layer(), { buildPerTest: true })("Choose", (it) => {
  const choice = HtmlLocator.role("combobox", { name: "Your GPU" })

  it.effect.each([["word"], ["code"], ["button"], ["field"]] as const)(
    "Choice says what is chosen, and sends another, as %s",
    ([look]) =>
      Effect.gen(function* () {
        const play = yield* withChoice(look)
        yield* play.expect(choice).toHaveText("RTX 4070")
        yield* play.click(choice)
        yield* play.expect(option(/^RTX 4070/)).toHaveAttribute("aria-selected", "true")
        yield* play.click(option(/^A100/))
        yield* play.expect(choice).toHaveText("A100")
        yield* play.expect(choice).toHaveAttribute("aria-expanded", "false")
        yield* play.expect(sent).toHaveText("a100")
      })
  )

  it.effect("Choice opens and picks by keyboard, and Escape changes nothing", () =>
    Effect.gen(function* () {
      const play = yield* withChoice("word")
      yield* play.focus(choice)
      yield* play.keydown(choice, "ArrowDown")
      yield* play.expect(choice).toHaveAttribute("aria-expanded", "true")
      yield* play.keydown(option(/^RTX 4070/), "Escape")
      yield* play.expect(choice).toHaveAttribute("aria-expanded", "false")
      yield* play.expect(sent).toHaveText("")
    })
  )

  it.effect("Choice can't be opened while it is disabled", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h) =>
        Choice(h, {
          key: "gpu",
          props: { name: "Your GPU", look: "field", value: "a100", options: gpus, disabled: true },
          onEmit: { Picked: () => undefined }
        })
      )
      yield* play.expect(choice).toBeDisabled()
    })
  )

  const samplers = [
    { value: "euler", label: "euler", says: "Quick, and the same each time." },
    { value: "dpmpp_2m", label: "dpmpp_2m" },
    { value: "uni_pc", label: "uni_pc" }
  ]
  const picker = Locator.className("choice-trigger")
  const found = HtmlLocator.role("option")
  const field = Locator.className("pick-field")
  const withPick = open("euler", (h, { set, value }) =>
    Pick(h, {
      key: "sampler",
      props: { name: "Sampler", value: `${value}`, options: samplers },
      onEmit: { Picked: (picked) => set(picked.value) }
    })
  )

  it.effect("Pick finds a name by a part of it, and marks the part", () =>
    Effect.gen(function* () {
      const play = yield* withPick
      yield* play.expect(picker).toHaveAccessibleName("Sampler")
      yield* play.click(picker)
      yield* play.expect(found).toHaveCount(3)
      yield* play.type(field, "PC")
      yield* play.expect(found).toHaveCount(1)
      yield* play.expect(Locator.tag("mark")).toHaveText("pc")
      yield* play.keydown(field, "Enter")
      yield* play.expect(sent).toHaveText("uni_pc")
      yield* play.expect(picker).toHaveText("uni_pc")
    })
  )

  it.effect("Pick says so when there is none", () =>
    Effect.gen(function* () {
      const play = yield* withPick
      yield* play.click(picker)
      yield* play.type(field, "sde")
      yield* play.expect(found).toHaveCount(0)
      yield* play.expect(Locator.className("pick-none")).toHaveText("There is none by that name.")
    })
  )

  it.effect("Segments says which one is on, and sends another by press and by key", () =>
    Effect.gen(function* () {
      const play = yield* open("typescript", (h, { set, value }) =>
        Segments(h, {
          name: "Written as",
          value: `${value}`,
          items: [
            { value: "typescript", label: "TypeScript" },
            { value: "json", label: "JSON" }
          ],
          onPick: set
        })
      )
      yield* play.expect(HtmlLocator.role("group", { name: "Written as" })).toExist()
      yield* play.expect(button("TypeScript")).toHaveAttribute("aria-pressed", "true")
      yield* play.click(button("JSON"))
      yield* play.expect(button("JSON")).toHaveAttribute("aria-pressed", "true")
      yield* play.expect(button("TypeScript")).toHaveAttribute("aria-pressed", "false")
      yield* play.expect(sent).toHaveText("json")
      // Pressing the one that is on turns nothing off.
      yield* play.click(button("JSON"))
      yield* play.expect(button("JSON")).toHaveAttribute("aria-pressed", "true")
      yield* play.expect(sent).toHaveText("json")
    })
  )

  it.effect("Ways is a question whose answers say what comes of them", () =>
    Effect.gen(function* () {
      const play = yield* open("here", (h, { set, value }) =>
        Ways(h, {
          key: "where",
          asks: "Where does it run?",
          value: `${value}`,
          items: [
            { value: "here", label: "On this computer", note: "ComfyUI at port 8188" },
            { value: "there", label: "On another one", note: "By its address" },
            { value: "pool", label: "On a pool of them", note: "Needs two or more", disabled: true }
          ],
          onPick: set
        })
      )
      yield* play.expect(HtmlLocator.role("radiogroup", { name: "Where does it run?" })).toExist()
      yield* play.expect(radio(/^On this computer/)).toBeChecked()
      yield* play.expect(radio(/^On a pool/)).toHaveText(/Needs two or more/)
      yield* play.expect(radio(/^On a pool/)).toBeDisabled()
      yield* play.click(radio(/^On another one/))
      yield* play.expect(radio(/^On another one/)).toBeChecked()
      yield* play.expect(radio(/^On this computer/)).toBeChecked(false)
      yield* play.expect(sent).toHaveText("there")
    })
  )

  it.effect("OnOff turns on by its label, unless it is fixed", () =>
    Effect.gen(function* () {
      const play = yield* open(false, (h, { set, value }) =>
        h.div(
          OnOff(h, { label: "Show notes", on: value === true, onSet: set }),
          OnOff(h, { label: "Its workflow", on: true, isFixed: true, onSet: set })
        )
      )
      const notes = HtmlLocator.role("switch", { name: "Show notes" })
      yield* play.expect(notes).toBeChecked(false)
      yield* play.click("Show notes")
      yield* play.expect(notes).toBeChecked()
      yield* play.expect(sent).toHaveText("true")
      yield* play.expect(HtmlLocator.role("switch", { name: "Its workflow" })).toBeDisabled()
    })
  )

  it.effect("Bars says how often each value is used, and sends the one that is pressed as it is", () =>
    Effect.gen(function* () {
      const play = yield* open(20, (h, { set, value }) =>
        Bars(h, {
          name: "Steps",
          value,
          bars: [
            { value: 8, count: 1, note: "4 s" },
            { value: 20, count: 12, note: "9 s" }
          ],
          onPick: set
        })
      )
      yield* play.expect(HtmlLocator.role("group", { name: "Steps" })).toExist()
      yield* play.expect(button("20, used 12 times, 9 s")).toHaveAttribute("aria-pressed", "true")
      yield* play.click(button("8, used once, 4 s"))
      yield* play.expect(button(/^8,/)).toHaveAttribute("aria-pressed", "true")
      yield* play.expect(sent).toHaveText("8")
    })
  )
})
