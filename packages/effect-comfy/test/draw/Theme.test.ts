import { Theme } from "../../src/draw/index.ts"
import { Samples } from "../../src/testing/index.ts"
import * as Color from "@effect-diagram/scene/Color"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option, Record, String } from "effect"
import { Base64 } from "effect/encoding"

// The parts of a theme that ComfyUI exports in Settings > Appearance.
const exported = {
  id: "mine",
  name: "Mine",
  colors: {
    node_slot: { MODEL: "#112233", MYTYPE: "#445566", CLIP: "" },
    litegraph_base: {
      CLEAR_BACKGROUND_COLOR: "#101418",
      NODE_DEFAULT_COLOR: "#202428",
      NODE_DEFAULT_BGCOLOR: "#303438",
      LINK_COLOR: "#99aabb",
      WIDGET_OUTLINE_COLOR: "#778899",
      NODE_TITLE_COLOR: 7
    },
    comfy_base: { "comfy-menu-bg": "#0a0b0c", "fg-color": "#fefefe" }
  }
}

// One tile in each layout a PNG can have, its rows stored with each of PNG's
// filters in turn: grey 85, with grey 170 along the top, down the left and at
// (5, 5). Pillow reads the same picture from every one.
const layouts = {
  "grey, 2 bits":
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKAgAAAADi6YjAAAAAIUlEQVR42mNYtWoB49QDv5kYGBiYvR/8YwHSDFNTA9DFABVIDEWF3cWyAAAAAElFTkSuQmCC",
  grey: "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAAAAACoWZBhAAAAJUlEQVR42mNYBQeMq1YzQAETAxwwh16DMVkQogyrQoEATJCiDQCrIg+1rJmBAQAAAABJRU5ErkJggg==",
  "grey, 16 bits":
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKEAAAAAD4yUwiAAAALElEQVR42mNYhQUwrlq1ejUDGmBiwAKYQ0OvXUMXZMGmkmHVqlAoQLBoYREAzusfVfu/2xMAAAAASUVORK5CYII=",
  "grey and alpha":
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAQAAAAnOwc2AAAAK0lEQVR42mNY9R8TMq76v5oBHTAxYAHMoQ3XMARZsKlkWPU/FAoRLFpYBADDHCafev1nSwAAAABJRU5ErkJggg==",
  color:
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAL0lEQVR42mNYhRcwAvHq1asZcAAmBryAOTQ09Nq1a7ikWfDrZgDaHYoE0LgD6TQAa78u9RgxnS0AAAAASUVORK5CYII=",
  "color and alpha":
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAANklEQVR42mNYtWrVf2IwI4hYvXo1AyHAxEAkYA4NDW24du0aQYUsxJrIAHIj0FQUjE1sKHgGADU8Rd91wO/OAAAAAElFTkSuQmCC",
  "a palette, 1 bit":
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKAQMAAAC3/F3+AAAABlBMVEVVVVWqqqpDAFmDAAAAHElEQVR42mP4f4CxoYGJgYHZ4QALAwNDCwMyFwB1xwZY/jYusAAAAABJRU5ErkJggg==",
  "a palette":
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAMAAAC67D+PAAAABlBMVEVVVVWqqqpDAFmDAAAAH0lEQVR42mNgRAL/GaCAiQEOmBnhTBaEKAMjgiBBGwCUKwIjyUca5wAAAABJRU5ErkJggg=="
}
const seeThrough =
  "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKAQMAAAC3/F3+AAAABlBMVEUoPFDIZDK3vlxqAAAAAnRSTlP/gAgPs2oAAAAcSURBVHjaY/h/gLGhgYmBgdnhAAsDA0MLAzIXAHXHBlj+Ni6wAAAAAElFTkSuQmCC"
const photograph =
  "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAkElEQVR42oXOuw2DQBBF0cv+sbRy4mQSJ06cOKEN2qABFzBt0AZt0AadeNgICSFLJxhpfg9AYIARJlCYYYEVNuisKXRX3L4rNmSFRwISkYRkpCC9t7u1ulp9E5rYJBP2bXuBAw/hRBGNg95GvU/6UJVZn4u+Vn1v+uksqJCu/I325Zil1tyUpj9Hi5AgQ4H+BxhKFve1xrbpAAAAAElFTkSuQmCC"

const png = (base64: string) => `data:image/png;base64,${base64}`

// A PNG of one grey pixel of this many bits, whose row is one byte of zlib's.
const pixelOf = (depth: number) =>
  Samples.png(
    Samples.pngChunk("IHDR", Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, depth, 0, 0, 0, 0)),
    Samples.pngChunk("IDAT", Uint8Array.of(0x78, 0x9c, 0x63, 0, 0, 0, 1, 0, 1))
  )

const canvasOf = Effect.fnUntraced(function* (
  image: string | undefined,
  { clear = "#000000", ...file }: { readonly clear?: string; readonly [field: string]: unknown } = {}
) {
  const { canvas, tile } = yield* Theme.fromFile({
    id: "mine",
    ...file,
    colors: { litegraph_base: { CLEAR_BACKGROUND_COLOR: clear, BACKGROUND_IMAGE: image } }
  })
  return { canvas, tile: Option.getOrNull(tile) }
})

describe("the canvas of a theme", () => {
  it.effect("is the theme's tile at half strength over its color, whatever the layout of the PNG", () =>
    Effect.gen(function* () {
      const path = "M0 0h10v1h-10zM0 1h1v9h-1zM5 5h1v1h-1z"
      for (const [layout, base64] of Record.toEntries(layouts)) {
        assert.deepStrictEqual(
          yield* canvasOf(png(base64)),
          { canvas: "#2a2a2a", tile: { size: 10, shapes: [{ color: "#555555", path }] } },
          layout
        )
      }
      // A line of half the strength of the rest.
      assert.deepStrictEqual(yield* canvasOf(png(seeThrough)), {
        canvas: "#141e28",
        tile: { size: 10, shapes: [{ color: "#32190c", path }] }
      })
    })
  )

  it.effect("has the tile of ComfyUI's own theme when it names none", () =>
    Effect.gen(function* () {
      const { canvas, tile } = yield* canvasOf(undefined, { clear: "#141414" })
      assert.deepStrictEqual([canvas, tile], [Theme.dark.canvas, Option.getOrNull(Theme.dark.tile)])
      assert.strictEqual((yield* canvasOf(undefined, { clear: "#203040" })).canvas, "#212931")
      // The light theme has its tile as a GIF.
      const day = yield* canvasOf("data:image/gif;base64,R0lGODlh", { clear: "lightgray", light_theme: true })
      assert.deepStrictEqual([day.canvas, day.tile], [Theme.light.canvas, Option.getOrNull(Theme.light.tile)])
    })
  )

  it.effect("is one color without a picture that can be repeated", () =>
    Effect.gen(function* () {
      const plain = { canvas: "#102030", tile: null }
      const cases = {
        "no picture": "",
        "one kept on ComfyUI's server": "/assets/images/fennec-daisies.png",
        "one cut short": png(String.slice(layouts.grey, 0, 90)),
        "one that is no PNG": png("AAAA"),
        "one whose pixels have no bits": png(Base64.encode(pixelOf(0))),
        "one whose pixels have bits that PNG has no way for": png(Base64.encode(pixelOf(3))),
        "one that is not base64": png("*")
      }
      for (const [about, image] of Record.toEntries(cases)) {
        assert.deepStrictEqual(yield* canvasOf(image, { clear: "#102030" }), plain, about)
      }
      const wallpaper = { clear: "#102030", canvas_background_mode: "cover" }
      assert.deepStrictEqual(yield* canvasOf(png(layouts.color), wallpaper), plain)
      // A photograph gives the canvas the color it has from afar.
      assert.deepStrictEqual(yield* canvasOf(png(photograph)), { canvas: "#38380a", tile: null })
    })
  )
})

// The radius of a node and how much lighter it is, by a theme that says so.
const themeOf = (radius: unknown, lightness: unknown) =>
  Effect.map(
    Theme.fromFile({
      id: "mine",
      colors: { theme: { "node-radius": radius }, litegraph_base: { NODE_LIGHTNESS: lightness } }
    }),
    ({ lighten, nodes2 }) => [nodes2.radius, lighten]
  )

describe("Theme.fromFile", () => {
  it.effect("takes the colors a file sets, and the dark theme's where it sets none", () =>
    Effect.gen(function* () {
      const theme = yield* Theme.fromFile(exported)
      assert.strictEqual(theme.name, "Mine")
      assert.isFalse(theme.light)
      assert.strictEqual(theme.link, "#99aabb")
      assert.strictEqual(theme.classic.body, "#303438")
      // Not a color, so it counts as not set.
      assert.strictEqual(theme.classic.title, Theme.dark.classic.title)
      assert.deepStrictEqual(Record.get(theme.slots, "MODEL"), Option.some("#112233"))
      assert.deepStrictEqual(Record.get(theme.slots, "MYTYPE"), Option.some("#445566"))
      assert.deepStrictEqual(Record.get(theme.slots, "VAE"), Record.get(Theme.dark.slots, "VAE"))
    })
  )

  it.effect("makes the colors of Nodes 2.0 from the others, which older themes have", () =>
    Effect.gen(function* () {
      const { nodes2 } = yield* Theme.fromFile(exported)
      assert.strictEqual(nodes2.header, "#202428")
      assert.strictEqual(nodes2.body, "#303438")
      assert.strictEqual(nodes2.panel, "#0a0b0c")
      assert.strictEqual(nodes2.value, "#fefefe")
      assert.strictEqual(nodes2.edge, "#778899")
    })
  )

  it.effect("takes those a newer theme sets for Nodes 2.0 itself", () =>
    Effect.gen(function* () {
      const own = { node: "#29443a", "node-border": "#668579", "node-radius": "18px", destructive: "#aa0011" }
      const { nodes2 } = yield* Theme.fromFile({ ...exported, colors: { ...exported.colors, theme: own } })
      assert.deepStrictEqual([nodes2.body, nodes2.edge, nodes2.radius], ["#29443a", "#668579", 18])
      assert.deepStrictEqual([nodes2.header, nodes2.failed], ["#202428", "#aa0011"])
    })
  )

  it.effect("takes no size and no lightness that is not a number", () =>
    Effect.gen(function* () {
      const { lighten, nodes2 } = Theme.dark
      assert.deepStrictEqual(yield* themeOf("6.5px", 0.2), [6.5, 0.2])
      assert.deepStrictEqual(yield* themeOf(`${String.repeat("9", 400)}px`, "0.2"), [nodes2.radius, lighten])
      assert.deepStrictEqual(yield* themeOf("-3px", null), [nodes2.radius, lighten])
      assert.deepStrictEqual(yield* themeOf(12, undefined), [nodes2.radius, lighten])
    })
  )

  it.effect("starts a light theme from the light one", () =>
    Effect.gen(function* () {
      const theme = yield* Theme.fromFile({ id: "day", name: "Day", light_theme: true, colors: {} })
      assert.isTrue(theme.light)
      assert.strictEqual(theme.canvas, Theme.light.canvas)
      assert.deepStrictEqual(theme.classic, Theme.light.classic)
      // Its Nodes 2.0 are in the colors that ComfyUI's page has when it is light.
      const { icon, panel, raised, value } = theme.nodes2
      assert.deepStrictEqual([panel, value, icon], ["#ffffff", "#222222", "#444444"])
      assert.deepStrictEqual(Color.rgba(raised), Color.rgba("#dfdfdf"))
    })
  )

  it.effect("keeps the colors of Nodes 2.0 that ComfyUI's own two themes have, whatever else they set", () =>
    Effect.gen(function* () {
      for (const [id, base] of [
        ["dark", Theme.dark],
        ["light", Theme.light]
      ] as const) {
        const theme = yield* Theme.fromFile({ ...exported, id, light_theme: base.light })
        assert.deepStrictEqual(theme.nodes2, base.nodes2)
        assert.strictEqual(theme.classic.body, "#303438")
      }
    })
  )

  it.effect("refuses a file that is not a theme", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Theme.fromFile({ nodes: [], links: [] }))
      assert.instanceOf(error, Theme.ThemeInvalid)
      assert.match(error.message, /^This is not a ComfyUI theme \(Settings > Appearance exports one\)/)
    })
  )
})
