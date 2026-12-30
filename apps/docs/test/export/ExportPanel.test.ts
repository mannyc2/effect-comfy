import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Record } from "effect"
import { HttpClient, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { RpcTest } from "effect/rpc"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { layer as commands } from "../../src/export/commands.ts"
import { Drawer } from "../../src/export/Drawer.ts"
import { Drawing } from "../../src/export/Drawing.ts"
import { ExportPanelNoDeps } from "../../src/export/ExportPanel.ts"
import { NodeSpecs } from "../../src/export/Specs.ts"
import { editor, handlers, pictureOf, specs } from "./samples.ts"

/** The panel with all that it does, the drawing in memory, and an address for each picture that answers with this. */
const panelWith = (answer: (request: HttpClientRequest.HttpClientRequest) => Response) =>
  ExportPanelNoDeps.pipe(
    Component.provide(
      commands.pipe(
        Layer.provide([
          Layer.effect(Drawer, RpcTest.makeClient(Drawing)).pipe(Layer.provide(handlers), Layer.orDie),
          Layer.succeed(NodeSpecs, NodeSpecs.of({ specsFor: () => Effect.succeed(specs) })),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => Effect.sync(() => HttpClientResponse.fromWeb(request, answer(request))))
          )
        ])
      )
    )
  )

const found = () => new Response(pictureOf(64, 48).slice().buffer)
const Panel = panelWith(() => found())

/** Two nodes that end in a picture. */
const twoEnds = {
  ...editor,
  nodes: [
    ...editor.nodes,
    {
      id: 21,
      type: "PreviewImage",
      title: "Preview",
      pos: [0, 900],
      size: [200, 200],
      mode: 0,
      inputs: [{ name: "images", type: "IMAGE", link: null }]
    }
  ]
}

const button = (name: string) => HtmlLocator.role("button", { name })
const radio = (name: string) => HtmlLocator.role("radio", { name })
const status = HtmlLocator.role("status")
const photo = new File([pictureOf(64, 48).slice().buffer], "photo.png", { type: "image/png" })

const lastSaved = Effect.gen(function* () {
  const file = Option.getOrThrow(Array.last((yield* TestFiles.TestFiles).downloads()))
  return { name: file.name, text: yield* Effect.promise(() => file.text()) }
})

layer(Layer.merge(TestHost.layer(), TestFiles.layer), { buildPerTest: true })("ExportPanel", (it) => {
  it.effect("saves what it shows, under its title", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Panel, { title: "cat", editor })
      yield* play.click(radio("Rows"))
      yield* play.type(HtmlLocator.role("textbox", { name: "Title" }), "A cat / two: hats")
      yield* play.click(button("SVG"))
      yield* play.expect(status).toHaveText("Saved to your downloads.")
      const { name, text } = yield* lastSaved
      assert.strictEqual(name, "A cat two hats.workflow.svg")
      assert.include(text, "A cat / two: hats")
      assert.include(text, "Read me first")

      // Without its workflow, it has nothing that the picture doesn't show.
      yield* play.click(HtmlLocator.role("switch", { name: "Put the workflow in the file" }))
      yield* play.click(button("SVG"))
      assert.notInclude((yield* lastSaved).text, "Read me first")
    })
  )

  it.effect("puts the picture that someone chose behind the window, unless they chose something else", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Panel, { title: "cat", editor })
      yield* play.expect(radio("Gradient")).toBeChecked()
      yield* play.click(button("Add a picture"))
      yield* TestFiles.choose([photo])
      yield* play.expect(radio("Its picture")).toBeChecked()

      yield* play.click(button("Remove"))
      yield* play.expect(radio("Gradient")).toBeChecked()

      yield* play.click(button("Add a picture"))
      yield* TestFiles.choose([photo])
      yield* play.click(radio("Lines"))
      yield* play.click(button("Change"))
      yield* TestFiles.choose([photo])
      yield* play.expect(radio("Lines")).toBeChecked()
      yield* play.click(button("Remove"))
      yield* play.expect(radio("Lines")).toBeChecked()
    })
  )

  it.effect("changes the picture on the node that shows it, whichever that is", () =>
    Effect.gen(function* () {
      const pictures = [{ node: "9", href: "/made.png" }]
      const play = yield* HtmlPlay.make(Panel, { title: "cat", editor: twoEnds, pictures })
      const node = HtmlLocator.role("combobox", { name: /The node that shows it/ })
      yield* play.expect(node).toHaveText(/Save Image/)
      yield* play.click(button("Change"))
      yield* TestFiles.choose([photo])
      yield* play.expect(node).toHaveText(/Save Image/)
    })
  )

  it.effect("tells that a picture did not load, asks for it again, and adds no headers for tracing", () =>
    Effect.gen(function* () {
      const asked: Array<HttpClientRequest.HttpClientRequest> = []
      const Flaky = panelWith((request) => {
        asked.push(request)
        return asked.length === 1 ? new Response("", { status: 503 }) : found()
      })
      const pictures = [{ node: "9", href: "https://comfy.example/view?filename=cat.png" }]
      const play = yield* HtmlPlay.make(Flaky, { title: "cat", editor, pictures })
      yield* play.expect(status).toHaveText("The picture could not be read, so this is drawn without it.")
      yield* play.click(radio("Rows"))
      yield* play.expect(status).toHaveText("")
      // The file has the picture that the panel has.
      yield* play.click(button("SVG"))
      yield* play.expect(status).toHaveText("Saved to your downloads.")
      assert.strictEqual(asked.length, 2)
      assert.deepStrictEqual(
        Array.map(asked, ({ headers }) => Record.keys({ ...headers })),
        [[], []]
      )
    })
  )

  it.effect("starts with the picture that the page came with, and tells what is set from there on", () =>
    Effect.gen(function* () {
      const before = yield* HtmlPlay.make(Panel, { title: "cat", editor })
      const first = yield* Effect.orDie(Effect.fromNullishOr(before.root.model()?.drew))
      const play = yield* HtmlPlay.make(Panel, { title: "cat", editor, first })
      yield* play.expect(HtmlLocator.role("img", { name: first.drawn.scene.description })).toHaveCount(1)
      assert.deepStrictEqual(play.root.emitted, [])

      yield* play.click(radio("Rows"))
      yield* play.click(HtmlLocator.role("switch", { name: "Put the workflow in the file" }))
      const { chosen } = Option.getOrThrow(Array.last(play.root.emitted))
      assert.strictEqual(chosen.settings.arrangement, "rows")
      assert.isFalse(chosen.holdsWorkflow)
      assert.isTrue(chosen.hasNotes)
      assert.deepStrictEqual(chosen.about, first.about)
    })
  )

  it.effect("says why there is no picture, and has none to save", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Panel, { title: "cat", editor: { nodes: "none" } })
      yield* play.expect(status).toHaveText(/^This is not a ComfyUI workflow/)
      yield* play.expect(button("Download PNG")).toBeDisabled()
    })
  )
})
