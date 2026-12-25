import { assert, layer, vi } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Button, ButtonLink } from "../../src/ui/Button.ts"
import { CopyButton } from "../../src/ui/CopyButton.ts"
import { IconButton } from "../../src/ui/IconButton.ts"
import { button, open, sent } from "./page.ts"

/** The clipboard of a browser that lets the page write, for the life of a test. */
const clipboard = Effect.acquireRelease(
  Effect.sync(() => {
    const written: Array<string> = []
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: (text: string) => {
          written.push(text)
          return Promise.resolve()
        }
      }
    })
    return written
  }),
  () => Effect.sync(() => vi.unstubAllGlobals())
)

layer(TestHost.layer(), { buildPerTest: true })("Press", (it) => {
  it.effect("Button sends its message, and is no submit button", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h, { say }) => Button(h, { icon: "play", onPress: say("ran") }).children("Run it"))
      yield* play.click(button("Run it"))
      yield* play.expect(sent).toHaveText("ran")
      yield* play.expect(button("Run it")).toHaveAttribute("type", "button")
    })
  )

  it.effect("Button keeps its words and the focus while it is busy, and sends nothing", () =>
    Effect.gen(function* () {
      const play = yield* open(false, (h, { set, value }) =>
        Button(h, { busy: value === true, onPress: set(true) }).children("Save")
      )
      const save = button("Save")
      yield* play.click(save)
      yield* play.expect(sent).toHaveText("true")
      yield* play.expect(save).toBeFocused()
      yield* play.expect(save).toHaveAttributes({ "aria-disabled": "true", disabled: false })
      yield* play.click(save)
      yield* play.expectIgnored()
      yield* play.expect(sent).toHaveText("true")
    })
  )

  it.effect("Button that is disabled can't be pressed", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h, { say }) =>
        Button(h, { disabled: true, onPress: say("saved") }).children("Save")
      )
      yield* play.expect(button("Save")).toBeDisabled()
    })
  )

  it.effect("ButtonLink is a link", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h) => ButtonLink(h, { href: "/guides" }).children("Get started"))
      yield* play.expect(HtmlLocator.role("link", { name: "Get started" })).toHaveAttribute("href", "/guides")
    })
  )

  it.effect("IconButton has its name for those who hear the page, and beside the pointer", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h, { say }) =>
        IconButton(h, { icon: "fit", name: "Fit to the window", onPress: say("fitted") })
      )
      yield* play.expect(button("Fit to the window")).toHaveAttribute("data-tip", "Fit to the window")
      yield* play.click(button("Fit to the window"))
      yield* play.expect(sent).toHaveText("fitted")
    })
  )

  it.effect("CopyButton copies, says so, and is itself again after a moment", () =>
    Effect.gen(function* () {
      const written = yield* clipboard
      const play = yield* open("", (h) =>
        CopyButton(h, { key: "copy", props: { text: "bun add effect-comfy", name: "Copy the command", look: "solid" } })
      )
      yield* play.click(button("Copy the command"))
      yield* play.expect(button("Copied")).toExist()
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Copied")
      assert.deepStrictEqual(written, ["bun add effect-comfy"])
      yield* TestClock.adjust("2 seconds")
      yield* play.expect(button("Copy the command")).toExist()
      yield* play.expect(HtmlLocator.role("status")).toHaveText("")
    })
  )

  it.effect.each([["icon"], ["outline"]] as const)(
    "CopyButton says what to do when the browser refuses, as %s",
    ([look]) =>
      Effect.gen(function* () {
        // There is no clipboard here, as on an address without https.
        const play = yield* open("", (h) =>
          CopyButton(h, { key: "copy", props: { text: "bun add", name: "Copy it", look } })
        )
        const words = "Your browser refused. Select it to copy it."
        yield* play.click(button("Copy it"))
        yield* play.expect(HtmlLocator.role("status")).toHaveText(words)
        yield* play.expect(Locator.attr("data-tip", words)).toExist()
        // It stays for as long as it takes to read.
        yield* TestClock.adjust("3 seconds")
        yield* play.expect(HtmlLocator.role("status")).toHaveText(words)
        yield* TestClock.adjust("2 seconds")
        yield* play.expect(button("Copy it")).toExist()
      })
  )
})
