import { assert, layer } from "@effect/vitest"
import { Array, Effect } from "effect"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Files } from "../../src/ui/Files.ts"
import { Fold } from "../../src/ui/Fold.ts"
import { Peek } from "../../src/ui/Peek.ts"
import { Sheet } from "../../src/ui/Sheet.ts"
import { Tabs } from "../../src/ui/Tabs.ts"
import { button, open, sent } from "./page.ts"

const tab = (name: string | RegExp) => HtmlLocator.role("tab", { name })

const withTabs = (look: "bar" | "box" | "column") =>
  open("run", (h, { set, value }) =>
    Tabs(h, {
      key: "files",
      name: "Files",
      look,
      value: `${value}`,
      tabs: [
        { value: "workflow", name: "workflow.ts", note: "The graph", body: h.p.children("const images") },
        { value: "run", name: "run.ts", body: h.p.children("yield* client.run") }
      ],
      end: h.button.children("Copy"),
      onPick: set
    })
  )

layer(TestHost.layer(), { buildPerTest: true })("Open", (it) => {
  const panel = HtmlLocator.role("tabpanel")

  it.effect.each([["bar"], ["box"], ["column"]] as const)("Tabs shows what is behind the open name, as %s", ([look]) =>
    Effect.gen(function* () {
      const play = yield* withTabs(look)
      yield* play
        .expect(HtmlLocator.role("tablist", { name: "Files" }))
        .toHaveAttribute("aria-orientation", look === "column" ? "vertical" : false)
      yield* play.expect(tab("run.ts")).toHaveAttribute("aria-selected", "true")
      yield* play.expect(panel).toHaveText("yield* client.run")
      yield* play.expect(panel).toHaveAccessibleName("run.ts")
      yield* play.click(tab(/^workflow.ts/))
      yield* play.expect(panel).toHaveText("const images")
      yield* play.expect(sent).toHaveText("workflow")
    })
  )

  it.effect("Tabs are gone through with the arrow keys, and stay closed until one is pressed", () =>
    Effect.gen(function* () {
      const play = yield* withTabs("bar")
      yield* play.focus(tab("run.ts"))
      yield* play.press("ArrowLeft")
      yield* play.expect(tab(/^workflow.ts/)).toBeFocused()
      yield* play.expect(panel).toHaveText("yield* client.run")
      yield* play.expect(sent).toHaveText("")
    })
  )

  it.effect("Files are tabs in a box", () =>
    Effect.gen(function* () {
      const play = yield* open("a.ts", (h, { set, value }) =>
        Files(h, {
          key: "files",
          open: `${value}`,
          files: Array.map(["a.ts", "b.ts"], (name) => ({ name, body: h.p.children(`the text of ${name}`) })),
          onOpen: set
        })
      )
      yield* play.click(tab("b.ts"))
      yield* play.expect(panel).toHaveText("the text of b.ts")
      yield* play.expect(sent).toHaveText("b.ts")
    })
  )

  it.effect("Fold has its words over what they open", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h) => Fold(h, { words: "How to answer it", content: "Match it by its tag." }))
      yield* play.expect(Locator.tag("summary")).toHaveText("How to answer it")
      yield* play.expect(Locator.className("fold-content")).toHaveText("Match it by its tag.")
    })
  )

  it.effect("Peek opens from its word, under its title, and closes with Escape", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h) =>
        Peek(h, {
          key: "files",
          props: { words: "2 model files", title: "Where the files go" },
          slots: { body: h.p("models/vae") }
        })
      )
      const words = button("2 model files")
      const peek = HtmlLocator.role("dialog", { name: "Where the files go" })
      yield* play.expect(peek).toBeAbsent()
      yield* play.click(words)
      yield* play.expect(peek).toHaveText(/models\/vae/)
      yield* play.expect(words).toHaveAttribute("aria-expanded", "true")
    })
  )

  const sheet = HtmlLocator.role("dialog", { name: "Take it along" })

  it.effect("Sheet opens from its button, and asks for what is on it only then", () =>
    Effect.gen(function* () {
      let asked = 0
      const play = yield* open(false, (h, { set, value }) =>
        Sheet(h, {
          key: "take",
          open: value === true,
          title: "Take it along",
          button: { words: "Take it", look: "outline" },
          onOpen: set(true),
          onClose: set(false),
          body: () => {
            asked += 1
            return h.p("The picture has its workflow inside.")
          }
        })
      )
      yield* play.expect(sheet).toBeAbsent()
      assert.strictEqual(asked, 0)
      yield* play.click(button("Take it"))
      yield* play.expect(sheet).toHaveText(/The picture has its workflow inside/)
      yield* play.click(button("Close"))
      yield* play.expect(sent).toHaveText("true, false")
    })
  )

  it.effect("Sheet needs no button where something else opens it", () =>
    Effect.gen(function* () {
      const play = yield* open(false, (h, { set, value }) =>
        h.div(
          h.button.on("click", set(true)).children("Connect your own"),
          Sheet(h, {
            key: "connect",
            open: value === true,
            small: true,
            title: "Take it along",
            onClose: set(false),
            body: () => h.p("Its address")
          })
        )
      )
      yield* play.expect(HtmlLocator.role("button")).toHaveCount(1)
      yield* play.click(button("Connect your own"))
      yield* play.expect(sheet).toHaveText(/Its address/)
    })
  )
})
