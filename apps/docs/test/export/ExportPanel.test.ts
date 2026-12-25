import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { RpcTest } from "effect/rpc"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { Copy, Download, Draw, HoldPicture } from "../../src/export/commands.ts"
import { Drawer } from "../../src/export/Drawer.ts"
import { Drawing } from "../../src/export/Drawing.ts"
import { ExportPanelNoDeps } from "../../src/export/ExportPanel.ts"
import { NodeSpecs } from "../../src/export/Specs.ts"
import { editor, handlers, pictureOf, specs } from "./samples.ts"

/** The panel with all that it does, the drawing in memory, and an address for each picture that answers with one. */
const Panel = ExportPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(Draw.layer, Download.layer, Copy.layer, HoldPicture.layer).pipe(
      Layer.provide([
        Layer.effect(Drawer, RpcTest.makeClient(Drawing)).pipe(Layer.provide(handlers), Layer.orDie),
        Layer.succeed(NodeSpecs, NodeSpecs.of({ specsFor: () => Effect.succeed(specs) })),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, new Response(pictureOf(64, 48).slice().buffer)))
          )
        )
      ])
    )
  )
)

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

  it.effect("says why there is no picture, and has none to save", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Panel, { title: "cat", editor: { nodes: "none" } })
      yield* play.expect(status).toHaveText(/nodes/)
      yield* play.expect(button("Download PNG")).toBeDisabled()
    })
  )
})
