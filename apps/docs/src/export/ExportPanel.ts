/**
 * A workflow as a picture to share: how it is drawn, a picture that shows it as
 * you choose, and the file. All of it happens in the page, so a workflow that
 * someone opens here goes nowhere.
 *
 * Give it a `key` that changes with the workflow. It draws in a browser only, and
 * is worth loading late (`Component.lazy`).
 */
import { Array, Layer, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { DiagramView } from "effect-diagram/ui"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { FileDrop, Input } from "effect/ui/kit"
import { layouts } from "../data/layouts.ts"
import { Button } from "../ui/Button.ts"
import { Choice, type ChoiceOption } from "../ui/Choice.ts"
import { Icon } from "../ui/Icon.ts"
import { LayoutArt } from "../ui/LayoutArt.ts"
import { OnOff } from "../ui/OnOff.ts"
import { Segments } from "../ui/Segments.ts"
import { SizeArt } from "./art.ts"
import { Chosen, usualSharpness } from "./Chosen.ts"
import { Copy, Download, Draw, HoldPicture, layer as commands, Picture, WakeUp } from "./commands.ts"
import * as Drawer from "./Drawer.ts"
import { About, Drawn } from "./Drawing.ts"
import { pixelsOf } from "./pixels.ts"
import { Colors, type Ground, LookName, Part, Settings, type SizeName, usual } from "./Settings.ts"
import { type Tile, Tiles } from "./Tiles.ts"

const Format = Schema.Literals(["png", "svg"])

const Message = UiSchema.TaggedEnum({
  /** Someone is about to use what takes a while to load. */
  CameNear: {},
  Changed: { settings: Settings },
  ChosePicture: { file: Schema.instanceOf(File) },
  /** With these on its nodes. */
  Showed: { pictures: Schema.Array(Picture) },
  ClickedZoom: {},
  Drew: { about: About, drawn: Drawn, lacksPicture: Schema.Boolean },
  Failed: { reason: Schema.String },
  PickedSharpness: { sharpness: Schema.String },
  ToggledWorkflow: { holds: Schema.Boolean },
  ClickedDownload: { format: Format },
  ClickedCopy: {},
  Saved: { how: Schema.Literals(["downloaded", "copied"]) }
})

const sizes: ReadonlyArray<Tile<SizeName>> = [
  { value: "fit", label: "Any" },
  { value: "og", label: "Link" },
  { value: "square", label: "Square" },
  { value: "landscape", label: "Video" },
  { value: "vertical", label: "Phone" }
]

const grounds: ReadonlyArray<Tile<Ground>> = [
  { value: "gradient", label: "Gradient" },
  { value: "aurora", label: "Aurora" },
  { value: "dots", label: "Dots" },
  { value: "blueprint", label: "Lines" },
  { value: "canvas", label: "Canvas" },
  { value: "nothing", label: "Clear" }
]

/** Has the worker draw it. The picture before stays until this one is there. */
const drawing = (order: Parameters<typeof Draw.make>[0]) =>
  Draw.make(order).pipe(
    Command.match({
      onSuccess: (drew) => Message.Drew(drew),
      onFailure: ({ reason }) => Message.Failed({ reason })
    })
  )

/** A first picture goes behind the window too, and the last one takes that with it. */
const groundWith = (ground: Ground, before: ReadonlyArray<Picture>, after: ReadonlyArray<Picture>): Ground => {
  if (after.length === 0) {
    return ground === "picture" ? "gradient" : ground
  }
  return before.length === 0 ? "picture" : ground
}

const pictureTypes = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]

const isLook = Schema.is(LookName)
const isColors = Schema.is(Colors)

const whole = Part.cases.Whole.make({})
const nameOf = Part.match({
  Whole: () => "whole",
  Group: ({ index }) => `group ${index}`,
  Inside: ({ id }) => `in ${id}`
})

/** The parts of a workflow that make a picture of their own. */
const partsOf = ({ groups, subgraphs }: About): ReadonlyArray<{ readonly part: Part; readonly option: ChoiceOption }> =>
  Array.map(
    [
      { part: whole, label: "All of it", note: "" },
      ...Array.map(groups, ({ index, title }) => ({
        part: Part.cases.Group.make({ index }),
        label: title,
        note: "group"
      })),
      ...Array.map(subgraphs, ({ id, title }) => ({
        part: Part.cases.Inside.make({ id }),
        label: title,
        note: "subgraph"
      }))
    ],
    ({ label, note, part }) => ({ part, option: { value: nameOf(part), label, ...(note !== "" && { note }) } })
  )

/** The node that shows the picture: the one that already did, or else the last that something ends in. */
const showing = (about: About | undefined, [first]: ReadonlyArray<Picture>): Option.Option<string> =>
  Option.orElse(
    Option.map(Option.fromUndefinedOr(first), ({ node }) => node),
    () => Option.map(Array.last(about?.ends ?? []), ({ id }) => id)
  )

export const ExportPanelNoDeps = Html.component({
  name: "ExportPanel",
  // A picture that someone chose has an address only while the panel is there, so Back starts anew.
  restore: false,
  props: Schema.Struct({
    /** What the picture is called, and its file. */
    title: Schema.String,
    /** The workflow's file, as ComfyUI's editor saves it. */
    editor: Schema.Unknown,
    /** The pictures that its nodes show, such as the one that it made. */
    pictures: Schema.optionalKey(Schema.Array(Picture)),
    /** The first picture, for a page that comes with one. Then what draws loads only for the next. */
    first: Schema.optionalKey(Schema.Struct({ about: About, drawn: Drawn })),
    /** The page opens a file that is dropped here. Only on the line of the result it is the picture on a node. */
    leavesDrops: Schema.optionalKey(Schema.Boolean)
  }),
  model: Schema.Struct({
    /** What draws has begun to load. */
    isAwake: Schema.Boolean,
    settings: Settings,
    pictures: Schema.Array(Picture),
    /** The last picture, which stays until there is the next one. */
    drew: Schema.NullOr(Schema.Struct({ about: About, drawn: Drawn })),
    problem: Schema.NullOr(Schema.String),
    /** The picture is as large as it is, and not as large as there is room. */
    zoomed: Schema.Boolean,
    /** How many pixels a PNG has to each of the picture's. */
    sharpness: Schema.Finite,
    holdsWorkflow: Schema.Boolean,
    saved: Schema.NullOr(Schema.Literals(["downloaded", "copied"]))
  }),
  message: Message,
  /** Something was set, or is known now that wasn't before. */
  events: UiSchema.TaggedEnum({ Chose: { chosen: Chosen } })
}).make({
  init: ($) => {
    const { editor, first, pictures = [], title } = $.props
    const settings = usual(title, pictures.length > 0)
    const start = $.set({
      isAwake: first === undefined,
      settings,
      pictures,
      drew: first ?? null,
      problem: null,
      zoomed: false,
      sharpness: usualSharpness,
      holdsWorkflow: true,
      saved: null
    })
    return first === undefined ? start.run(drawing({ editor, pictures, settings })) : start
  },
  update: ($, message) => {
    const { drew, holdsWorkflow, pictures, settings, sharpness } = $.model
    const order = { editor: $.props.editor, pictures, settings }
    const pixels = drew === null ? null : pixelsOf(drew.drawn.scene, sharpness)
    const chose = (change: Partial<Chosen>, drawn = drew?.drawn) => {
      const all = { settings, pictures, sharpness, holdsWorkflow, about: drew?.about ?? null, ...change }
      const chosen: Chosen = {
        ...all,
        pictures: Array.filter(all.pictures, ({ node }) => !Array.contains(drawn?.absent ?? [], node)),
        hasNotes: drawn?.hasNotes ?? false
      }
      return { _tag: "Chose" as const, chosen }
    }
    return Message.match(message, {
      CameNear: () =>
        $.model.isAwake
          ? $.model
          : $.evolve({ isAwake: true }).run(WakeUp.make({ editor: $.props.editor }).pipe(Command.asNoop)),
      Changed: ({ settings: next }) =>
        $.evolve({ settings: next, saved: null })
          .run(drawing({ ...order, settings: next }))
          .emit(chose({ settings: next })),
      ChosePicture: ({ file }) =>
        Option.match(showing(drew?.about, pictures), {
          onNone: () => $.evolve({ problem: "No node of this workflow shows a picture that it made." }),
          onSome: (node) =>
            $.run(
              HoldPicture.make({ file }).pipe(Command.map((href) => Message.Showed({ pictures: [{ node, href }] })))
            )
        }),
      Showed: ({ pictures: next }) => {
        const changed: Settings = { ...settings, ground: groundWith(settings.ground, pictures, next) }
        return $.evolve({ pictures: next, settings: changed, saved: null })
          .run(drawing({ ...order, pictures: next, settings: changed }))
          .emit(chose({ pictures: next, settings: changed }))
      },
      ClickedZoom: () => $.evolve({ zoomed: !$.model.zoomed }),
      Drew: ({ about, drawn, lacksPicture }) =>
        $.evolve({
          drew: { about, drawn },
          problem: lacksPicture ? "The picture could not be read, so this is drawn without it." : null
        }).emit(chose({ about }, drawn)),
      Failed: ({ reason }) => $.evolve({ problem: reason }),
      PickedSharpness: ({ sharpness: next }) =>
        $.evolve({ sharpness: Number(next), saved: null }).emit(chose({ sharpness: Number(next) })),
      ToggledWorkflow: ({ holds }) =>
        $.evolve({ holdsWorkflow: holds, saved: null }).emit(chose({ holdsWorkflow: holds })),
      ClickedDownload: ({ format }) =>
        pixels === null
          ? $.model
          : $.evolve({ saved: null, problem: null }).run(
              Download.make({ ...order, format, pixels, holdsWorkflow }).pipe(
                Command.match({
                  onSuccess: () => Message.Saved({ how: "downloaded" }),
                  onFailure: ({ reason }) => Message.Failed({ reason })
                })
              )
            ),
      ClickedCopy: () =>
        pixels === null
          ? $.model
          : $.evolve({ saved: null, problem: null }).run(
              Copy.make({ ...order, pixels }).pipe(
                Command.match({
                  onSuccess: () => Message.Saved({ how: "copied" }),
                  onFailure: ({ reason }) => Message.Failed({ reason })
                })
              )
            ),
      Saved: ({ how }) => $.evolve({ saved: how })
    })
  },
  view: (h, { drew, holdsWorkflow, pictures, problem, saved, settings, sharpness, zoomed }) => {
    const to = (change: Partial<Settings>) => Message.Changed({ settings: { ...settings, ...change } })
    const isDrawing = h.isRunning(Draw)
    const isSaving = h.isRunning(Download) || h.isRunning(Copy)
    const parts = drew === null ? [] : partsOf(drew.about)
    const scene = drew?.drawn.scene
    const pixels = scene === undefined ? null : pixelsOf(scene, sharpness)
    const isOff = scene === undefined || isDrawing || isSaving
    const isWindow = settings.ground !== "canvas" && settings.ground !== "nothing"
    const [first] = pictures
    const ends = drew?.about.ends ?? []
    const canShow = Option.isSome(showing(drew?.about, pictures))
    const isMovable = ends.length > 1 && Array.some(ends, ({ id }) => id === first?.node)
    return FileDrop(h, {
      props: { accept: [...pictureTypes], disabled: !canShow },
      onEmit: {
        Picked: ({ files: [file] }) => (file === undefined ? undefined : Message.ChosePicture({ file })),
        Rejected: () =>
          Message.Failed({ reason: "That is no picture this page can show. Choose a PNG, JPEG, WebP, GIF or AVIF." })
      },
      view: ({ root, trigger }) => {
        const { leavesDrops = false } = h.props
        const all = h.div.class("export").on("pointerenter", Message.CameNear()).on("focusin", Message.CameNear())
        const made = h.span.class("export-made")
        return (leavesDrops ? all : root(all)).children(
          h.div
            .class("export-stage canvas-scope")
            .attr("aria-busy", isDrawing ? "true" : undefined)
            .children(
              h.div.class("export-view", settings.ground === "nothing" && "is-clear", zoomed && "is-zoomed").children(
                scene !== undefined &&
                  h.div
                    .class("export-picture")
                    .style({ "--ratio": `${scene.width / scene.height}`, "--width": `${scene.width}px` })
                    .children(DiagramView(h, scene, { scheme: "dark", label: scene.description })),
                scene === undefined && problem === null && h.p.class("export-wait").children("Drawing the workflow")
              ),
              scene !== undefined &&
                h.div
                  .class("export-zoom")
                  .children(
                    Button(h, { look: "quiet", small: true, onPress: Message.ClickedZoom() }).children(
                      zoomed ? "Fit it in" : "Full size"
                    )
                  )
            ),
          h.div.class("export-settings").children(
            parts.length > 1 &&
              h.div.class("export-line").children(
                "Show",
                Choice(h, {
                  key: "part",
                  props: {
                    name: "Show",
                    look: "button",
                    value: nameOf(settings.part),
                    options: Array.map(parts, ({ option }) => option)
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      to({
                        part: Option.match(
                          Array.findFirst(parts, ({ option }) => option.value === value),
                          { onNone: () => whole, onSome: ({ part }) => part }
                        )
                      })
                  }
                })
              ),
            Tiles(h, {
              name: "Arrange",
              value: settings.arrangement,
              tiles: layouts,
              art: (value) => LayoutArt(h, value),
              onPick: (arrangement) => to({ arrangement })
            }),
            Tiles(h, {
              name: "Shape",
              value: settings.size,
              tiles: sizes,
              art: (value) => SizeArt(h, value),
              onPick: (size) => to({ size })
            }),
            Tiles(h, {
              name: "Behind it",
              swatches: true,
              value: settings.ground,
              tiles: first === undefined ? grounds : [{ value: "picture", label: "Its picture" }, ...grounds],
              art: (value) => h.span.class("ground").attr("data-ground", value),
              onPick: (ground) => to({ ground })
            }),
            h.div.class("export-pair").children(
              Segments(h, {
                name: "Nodes",
                value: settings.look,
                items: [
                  { value: "nodes2", label: "Nodes 2.0" },
                  { value: "classic", label: "Classic" },
                  { value: "overview", label: "Overview" }
                ],
                onPick: (look) => to(isLook(look) ? { look } : {})
              }),
              Segments(h, {
                name: "Colors",
                value: settings.colors,
                items: [
                  { value: "dark", label: "Dark" },
                  { value: "light", label: "Light" }
                ],
                onPick: (colors) => to(isColors(colors) ? { colors } : {})
              })
            ),
            isWindow &&
              h.label.class("export-line").children(
                "Title",
                Input(h, {
                  element: h.input.class("export-title"),
                  props: { value: settings.title },
                  onUpdate: ({ value }) => to({ title: value })
                })
              ),
            canShow &&
              h.div.class("export-line").children(
                "Result",
                (leavesDrops ? root(made) : made).children(
                  first !== undefined &&
                    isMovable &&
                    Choice(h, {
                      key: "made",
                      props: {
                        name: "The node that shows it",
                        look: "button",
                        value: first.node,
                        options: Array.map(ends, ({ id, title }) => ({ value: id, label: title, note: id }))
                      },
                      onEmit: {
                        Picked: ({ value }) => Message.Showed({ pictures: [{ node: value, href: first.href }] })
                      }
                    }),
                  trigger(h.button.class("button button-outline button-small")).children(
                    first === undefined ? "Add a picture" : "Change"
                  ),
                  first !== undefined &&
                    Button(h, { look: "quiet", small: true, onPress: Message.Showed({ pictures: [] }) }).children(
                      "Remove"
                    )
                )
              ),
            drew !== null &&
              drew.drawn.hasNotes &&
              settings.arrangement !== "saved" &&
              // With a key each, one that goes leaves its state to no other.
              h.div
                .key("notes")
                .children(OnOff(h, { label: "Show its notes", on: settings.notes, onSet: (notes) => to({ notes }) })),
            h.div.key("holds").children(
              OnOff(h, {
                label: "Put the workflow in the file",
                on: holdsWorkflow,
                onSet: (holds) => Message.ToggledWorkflow({ holds })
              })
            )
          ),
          h.div.class("export-save").children(
            h.div.class("export-line").children(
              pixels !== null && h.span.class("export-pixels").children(`${pixels.width} \u{d7} ${pixels.height}`),
              Segments(h, {
                name: "Sharpness",
                value: `${sharpness}`,
                items: [
                  { value: "1", label: "1\u{d7}" },
                  { value: "2", label: "2\u{d7}" },
                  { value: "3", label: "3\u{d7}" }
                ],
                onPick: (next) => Message.PickedSharpness({ sharpness: next })
              })
            ),
            h.div.class("export-buttons").children(
              Button(h, { onPress: Message.ClickedDownload({ format: "png" }) })
                .disabled(isOff)
                .children("Download PNG"),
              Button(h, { look: "outline", onPress: Message.ClickedCopy() })
                .disabled(isOff)
                .children(Icon(h, saved === "copied" ? "check" : "copy"), saved === "copied" ? "Copied" : "Copy"),
              Button(h, { look: "quiet", onPress: Message.ClickedDownload({ format: "svg" }) })
                .disabled(isOff)
                .children("SVG")
            ),
            h.p
              .class("export-word", problem !== null && "is-wrong")
              .attr("role", "status")
              .children(problem ?? (saved === "downloaded" ? "Saved to your downloads." : ""))
          )
        )
      }
    })
  }
})

/** The panel with its worker. What it needs from the site is `NodeSpecs`. */
export const ExportPanel = Component.provide(
  ExportPanelNoDeps,
  commands.pipe(Layer.provide([Drawer.layer, FetchHttpClient.layer])),
  { onFailure: () => Message.Failed({ reason: "This browser did not start what draws the picture." }) }
)
