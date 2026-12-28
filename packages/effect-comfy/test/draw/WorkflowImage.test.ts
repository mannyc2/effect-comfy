import { Fonts, Frame, Look, Theme, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import * as Scene from "@effect-diagram/scene/Scene"
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Effect, Option, Predicate, Record, Schema, Stream, String } from "effect"
import { Xml } from "effect/encoding"
import { Samples } from "../../src/testing/index.ts"
import { PngMetadata } from "../../src/workflow/index.ts"
import { Env, linesOf, viewOf } from "./samples.ts"

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

// The parts of a workflow that a scene draws: `node-3`, `link-7`, `group-0`.
const partsOf = (scene: Scene.Scene, kind: string): ReadonlyArray<string> =>
  Array.dedupe(
    Array.flatMap(scene.marks, ({ part }) => (part !== undefined && String.startsWith(part, `${kind}-`) ? [part] : []))
  )

const onCanvas = ({ marks }: Scene.Scene) => Array.filter(marks, ({ part }) => part === "canvas")

const small = { width: 480, height: 300 }

// A WebP of one pixel.
const webp = Bytes.concat([
  new TextEncoder().encode("RIFF"),
  Uint8Array.of(26, 0, 0, 0),
  new TextEncoder().encode("WEBPVP8L"),
  Uint8Array.of(13, 0, 0, 0, 0x2f, 0, 0, 0, 0x10, 7, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 7, 0)
])

// What XML has no place for, or reads as its own: control characters, half of a
// pair, characters that are none, the end of a section, a tag and an entity.
const odd =
  '\0\b\t\n\v\f\r\x1b\x7f\u{85}\u{200b}\u{2028}\u{feff}\u{fffe}\u{ffff}\u{1ffff}\u{d800}]]> --> <b a="\'"> &amp; &nbsp;'

// Two notes, one this far to the left and one as far to the right.
const apart = (distance: number) =>
  viewOf({
    nodes: [
      { id: 1, type: "Note", pos: [-distance, 0] },
      { id: 2, type: "Note", pos: [distance, 0] }
    ]
  })

layer(Env)("WorkflowImage", (it) => {
  it.effect("draws every node, link and group, in both looks", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({
        ...Samples.txt2imgEditor,
        groups: [{ title: "Sampling", bounding: [840, 100, 400, 400] }]
      })
      for (const look of [Look.classic, Look.nodes2]) {
        const scene = yield* WorkflowImage.scene(view, { look })
        assert.lengthOf(partsOf(scene, "node"), 7)
        assert.lengthOf(partsOf(scene, "link"), 9)
        assert.deepStrictEqual(partsOf(scene, "group"), ["group-0"])
        const lines = linesOf(scene.marks)
        for (const text of ["Load Checkpoint", "KSampler", "Save Image", "Sampling", "156680208700286"]) {
          assert.include(lines, text)
        }
        const titles = Array.flatMap(scene.marks, (mark) =>
          mark.part === "group-0" && Predicate.isTagged(mark, "Text") ? [[mark.x, mark.y]] : []
        )
        assert.deepStrictEqual(titles, [[850, 122]])
      }
    })
  )

  it.effect("draws a PNG that opens as its workflow", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(Samples.txt2imgEditor)
      const options = { size: small, theme: Theme.light }
      const image = yield* WorkflowImage.png(view, options)
      const { height, width } = Option.getOrThrow(WorkflowView.picture(image))
      // Two pixels for each one of the size.
      assert.deepStrictEqual([width, height], [960, 600])
      const { workflow: held } = yield* PngMetadata.textChunks(image)
      assert.deepStrictEqual(yield* parseJson(held), Samples.txt2imgEditor)
      const without = yield* WorkflowImage.png(view, { ...options, embed: false })
      assert.deepStrictEqual(yield* PngMetadata.textChunks(without), {})
    })
  )

  it.effect("draws an SVG that needs no other file and opens as its workflow", () =>
    Effect.gen(function* () {
      // What would end the CDATA section the workflow is in, and what XML has no place for.
      const text = "a ]]> b <tag> \u{1F98A} \u{FFFE}\u{FFFF}"
      const file = { nodes: [{ id: 1, type: "Note", widgets_values: [text] }], links: [] }
      const view = yield* viewOf(file)
      const svg = yield* WorkflowImage.svg(view)
      const [, held] = Option.getOrThrow(String.match(svg, /<metadata><!\[CDATA\[(.*?)\]\]><\/metadata><\/svg>$/su))
      assert.deepStrictEqual(yield* parseJson(held), { workflow: file })
      assert.notMatch(svg, /[\u{FFFE}\u{FFFF}]/u)
      assert.notMatch(svg, /(?:href|src)="(?!data:|#)/)
      assert.match(svg, /@font-face/)
      assert.match(svg, /^<svg text-rendering="geometricPrecision" xmlns="[^"]*" /)
      assert.notInclude(yield* WorkflowImage.svg(view, { embed: false }), "CDATA")
    })
  )

  it.effect("draws an SVG that leaves its typefaces to the page", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(Samples.txt2imgEditor)
      const svg = yield* WorkflowImage.svg(view, { typefaces: false })
      assert.notMatch(svg, /@font-face|base64/)
      assert.include(svg, Fonts.sans)
      // The rest is as long, and differs only in what its ids start with.
      const whole = yield* WorkflowImage.svg(view)
      assert.lengthOf(String.replace(whole, /@font-face\{[^}]*\}/g, ""), svg.length)
    })
  )

  it.effect("draws an SVG that is sound XML, whatever the workflow has for text", () =>
    Effect.gen(function* () {
      const socket = { name: odd, label: odd, type: odd, link: null }
      const file = {
        nodes: [
          { id: 1, type: "Note", title: odd, widgets_values: [odd] },
          { id: 2, type: "MarkdownNote", title: odd, widgets_values: [`# ${odd}\n[${odd}](${odd})\n\n\`${odd}\``] },
          { id: odd, type: odd, inputs: [socket], outputs: [socket], widgets_values: { [odd]: odd } }
        ],
        links: [],
        groups: [{ title: odd, bounding: [0, 0, 200, 100], color: odd }]
      }
      const view = WorkflowView.withIds(yield* viewOf(file))
      for (const look of [Look.classic, Look.nodes2]) {
        const svg = yield* WorkflowImage.svg(view, { look, frame: Frame.window({ title: odd, caption: odd }) })
        const events = yield* Stream.make(svg).pipe(
          Stream.pipeThroughChannel(Xml.decodeString({ maxTokenSize: Infinity, namespaces: "strict" })),
          Stream.runCollect
        )
        const elements = Array.flatMap(events, (event) =>
          Predicate.isTagged(event, "StartElement") ? [event.name] : []
        )
        assert.include(elements, "text")
        assert.notInclude(elements, "b")
        const last = Array.findLast(events, (event) => Predicate.isTagged(event, "Text"))
        assert.deepStrictEqual(yield* parseJson(Option.getOrThrow(last).text), { workflow: file })
      }
    })
  )

  it.effect("shows a picture on its node, but in a PNG only of a kind the rasterizer reads", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({ nodes: [{ id: 9, type: "SaveImage", widgets_values: ["out"], size: [300, 300] }] })
      const png = yield* WorkflowImage.png(yield* viewOf({ nodes: [] }), { size: small })
      const pictures = Record.map({ png, webp }, (bytes) => ({ "9": Option.getOrThrow(WorkflowView.picture(bytes)) }))
      const [plain, special] = [
        WorkflowView.withPictures(view, pictures.png),
        WorkflowView.withPictures(view, pictures.webp)
      ]
      const options = { frame: Frame.none }
      const shown = yield* WorkflowImage.scene(plain, options)
      const image = Array.findFirst(shown.marks, (mark) => Predicate.isTagged(mark, "Image"))
      assert.strictEqual(Option.getOrThrow(image).part, "node-9")
      yield* WorkflowImage.png(plain, options)
      const error = yield* Effect.flip(WorkflowImage.png(special, options))
      assert.match(error.message, /^The workflow cannot be drawn: .* the one for node 9 is not/)
      assert.include(yield* WorkflowImage.svg(special, options), "data:image/webp")
    })
  )

  it.effect("draws the nodes alone where the frame is to show no canvas", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(Samples.txt2imgEditor)
      const [bare, clear] = [
        yield* WorkflowImage.scene(view, { frame: Frame.none }),
        yield* WorkflowImage.scene(view, { frame: Frame.transparent })
      ]
      assert.isTrue(Array.isReadonlyArrayNonEmpty(onCanvas(bare)))
      assert.deepStrictEqual(onCanvas(clear), [])
      assert.deepStrictEqual([clear.width, clear.height], [bare.width, bare.height])
      assert.strictEqual(clear.marks.length, bare.marks.length - onCanvas(bare).length)
    })
  )

  it.effect("makes a PNG so many times as large as asked, up to the most that can be posted", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({ nodes: [{ id: 1, type: "Note", size: [210, 100] }] })
      const sizeAt = (scale: number | undefined, size = small) =>
        Effect.map(WorkflowImage.png(view, { size, scale, frame: Frame.none }), (image) => {
          const { height, width } = Option.getOrThrow(WorkflowView.picture(image))
          return [width, height]
        })
      assert.deepStrictEqual(yield* sizeAt(undefined), [960, 600])
      assert.deepStrictEqual(yield* sizeAt(1), [480, 300])
      assert.deepStrictEqual(yield* sizeAt(0.5), [240, 150])
      // Flat ones, which take little time to draw however wide they are.
      const flat = { width: 80, height: 2 }
      assert.deepStrictEqual(yield* sizeAt(50, flat), [4000, 100])
      const [most = 0] = yield* sizeAt(1000, flat)
      assert.isAtMost(most, 8000)
    })
  )

  it.effect("tells why a workflow cannot be kept in its image, and draws it without", () =>
    Effect.gen(function* () {
      const deep = Array.reduce<number, unknown>(Array.range(1, 20_000), [], (inner) => [inner])
      const view = yield* viewOf({ nodes: [{ id: 1, type: "Note", properties: { deep } }] })
      const reasons = yield* Effect.all([
        Effect.flip(WorkflowImage.svg(view)),
        Effect.flip(WorkflowImage.png(view)),
        Effect.andThen(WorkflowImage.svg(view, { embed: false }), Effect.succeed({ reason: "drawn" }))
      ])
      const tooDeep =
        "it has lists or objects too deep in each other to be kept in the image. Leave the workflow out of it"
      assert.deepStrictEqual(
        Array.map(reasons, ({ reason }) => reason),
        [tooDeep, tooDeep, "drawn"]
      )
    })
  )

  it.effect("draws a workflow with nothing in it", () =>
    Effect.gen(function* () {
      const scene = yield* WorkflowImage.scene(yield* viewOf({ nodes: [] }))
      assert.isAbove(scene.width, 400)
    })
  )

  it.effect("tells why nodes that are too far apart cannot be drawn, and fits them in a picture of a size", () =>
    Effect.gen(function* () {
      const far = yield* apart(1e9)
      const thin = yield* Effect.flip(WorkflowImage.png(far, { frame: Frame.none }))
      assert.match(
        thin.message,
        /^The workflow cannot be drawn: a PNG of it would be less than a pixel high, .* a size/
      )
      const { height, width } = Option.getOrThrow(
        WorkflowView.picture(yield* WorkflowImage.png(far, { frame: Frame.none, size: small, scale: 1 }))
      )
      assert.deepStrictEqual([width, height], [small.width, small.height])
      const endless = yield* Effect.flip(WorkflowImage.svg(yield* apart(1e308), { frame: Frame.none }))
      assert.match(endless.message, /^The workflow cannot be drawn: no picture is Infinity by \d+ pixels$/)
      for (const frame of [Frame.window(), Frame.none]) {
        const overflow = yield* Effect.flip(WorkflowImage.scene(yield* apart(1e308), { frame, size: Frame.sizes.og }))
        assert.match(overflow.message, /^The workflow cannot be drawn: its nodes are too far apart/)
      }
      const nothing = yield* Effect.flip(WorkflowImage.svg(far, { size: { width: 0, height: 10 } }))
      assert.strictEqual(nothing.message, "The workflow cannot be drawn: no picture is 0 by 10 pixels")
    })
  )

  it.effect("refuses a scale that is not a positive finite number", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({ nodes: [{ id: 1, type: "Note", size: [210, 100] }] })
      for (const scale of [0, -1, Number.NaN, Infinity, -Infinity]) {
        const expected = `The workflow cannot be drawn: scale must be a positive number, not ${scale}`
        assert.strictEqual((yield* Effect.flip(WorkflowImage.scene(view, { scale }))).message, expected)
        assert.strictEqual((yield* Effect.flip(WorkflowImage.svg(view, { scale }))).message, expected)
        assert.strictEqual((yield* Effect.flip(WorkflowImage.png(view, { scale }))).message, expected)
      }
    })
  )

  // Sites refuse an image longer than about 8,000 pixels, or show it as a blur.
  it("tells which kinds of picture a PNG can show", () => {
    const kinds = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const
    assert.deepStrictEqual(
      Array.map(kinds, (mime) => WorkflowImage.fitsPng({ mime, data: "", width: 1, height: 1 })),
      [true, true, true, false]
    )
  })

  it.effect("draws the canvas's pattern as large for a workflow drawn small as for another", () =>
    Effect.gen(function* () {
      const scaleOfPattern = Effect.fnUntraced(function* (distance: number) {
        const scene = yield* WorkflowImage.scene(yield* apart(distance), { look: Look.classic, size: small })
        const pattern = Option.getOrThrow(Array.last(onCanvas(scene)))
        return Scene.worldTransform(scene, pattern)[0]
      })
      for (const distance of [0, 500, 2000, 9000]) {
        const scale = yield* scaleOfPattern(distance)
        assert.isAtLeast(scale, 0.5)
        assert.isBelow(scale, 2)
      }
    })
  )

  it.effect("keeps a PNG of a sprawling workflow to a size that can be posted", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({
        nodes: [
          { id: 1, type: "Note", pos: [0, 0] },
          { id: 2, type: "Note", pos: [30_000, 0] }
        ]
      })
      const { width } = Option.getOrThrow(WorkflowView.picture(yield* WorkflowImage.png(view, { frame: Frame.none })))
      assert.isAtMost(width, 8000)
    })
  )
})
