/** What the panel does beside showing: it has the worker draw, and gives the picture away as a file or a copy. */
import { Array, Cache, Context, Duration, Effect, Exit, Fiber, Layer, Option, Schema, String } from "effect"
import { HttpClient } from "effect/http"
import { Command } from "effect/ui"
import { HtmlFiles } from "effect/ui/html"
import { type EditorWorkflow, PngMetadata } from "effect-comfy/workflow"
import { Drawer } from "./Drawer.ts"
import { About, CannotDraw, Drawn, type Shown, type Subject } from "./Drawing.ts"
import { png } from "./pixels.ts"
import { Settings } from "./Settings.ts"
import { NodeSpecs } from "./Specs.ts"

/** A picture that a node shows. */
export const Picture = Schema.Struct({
  /** The id that ComfyUI has for the node. */
  node: Schema.String,
  /** Its address, of this page (`HoldPicture`) or another. */
  href: Schema.String
})
export type Picture = typeof Picture.Type

const Order = Schema.Struct({
  /** The workflow's file. */
  editor: Schema.Unknown,
  pictures: Schema.Array(Picture),
  settings: Settings
})
type Order = typeof Order.Type

/** The worker, with what the panel needs to know of a workflow before it can ask for a picture. */
const makeOrders = Effect.gen(function* () {
  const drawer = yield* Drawer
  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
  // One that did not load is asked for again with the next picture.
  const files = yield* Cache.makeWith(
    (href: string) =>
      client.get(href).pipe(
        Effect.flatMap((response) => response.arrayBuffer),
        Effect.map((buffer) => new Uint8Array(buffer)),
        // A server of another origin that lets a page have its pictures does not have to let it send headers.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false)
      ),
    { capacity: 8, timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero) }
  )
  // A workflow without its picture is still worth a picture.
  const shownOf = (pictures: ReadonlyArray<Picture>) =>
    Effect.map(
      Effect.forEach(
        pictures,
        ({ href, node }) => Effect.option(Effect.map(Cache.get(files, href), (bytes): Shown => ({ node, bytes }))),
        { concurrency: 4 }
      ),
      (shown) => Array.getSomes(shown)
    )
  const { specsFor } = yield* NodeSpecs
  const known = yield* Cache.make({
    capacity: 1,
    lookup: Effect.fnUntraced(function* (editor: unknown) {
      const specs = yield* specsFor(yield* drawer.Classes({ editor }))
      return { about: yield* drawer.Read({ editor, specs }), specs }
    })
  })
  const read = (editor: unknown) => Cache.get(known, editor)
  const subjectOf = ({ editor, pictures, settings }: Order) =>
    Effect.map(Effect.all([read(editor), shownOf(pictures)], { concurrency: 2 }), ([{ about, specs }, shown]) => ({
      about,
      subject: { editor, specs, shown, settings } satisfies Subject
    }))
  return { drawer, read, subjectOf }
})

/** One for all that the panel does, so that a file has what the panel shows. */
class Orders extends Context.Service<Orders, Effect.Success<typeof makeOrders>>()("docs/export/Orders") {
  static readonly layer = Layer.effect(this, makeOrders)
}

/** Loads what draws and has it read the workflow, some 2 MB of code and typefaces, before someone asks for a picture. */
export class WakeUp extends Command.Service<WakeUp>()("docs/export/WakeUp", { args: { editor: Schema.Unknown } }) {
  static readonly layer = this.toLayer(
    Effect.map(
      Orders,
      ({ read }) =>
        ({ editor }) =>
          // What keeps it from loading is said with the first picture that someone asks for.
          Effect.ignore(read(editor))
    )
  )
}

/** Gives a file that someone chose an address, for as long as the panel is there. */
export class HoldPicture extends Command.Service<HoldPicture>()("docs/export/HoldPicture", {
  args: { file: Schema.instanceOf(File) },
  success: Schema.String
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.acquireRelease(
        Effect.sync(() => new Set<string>()),
        (held) =>
          Effect.sync(() => {
            for (const href of held) {
              URL.revokeObjectURL(href)
            }
          })
      ),
      (held) =>
        ({ file }) =>
          Effect.sync(() => {
            const href = URL.createObjectURL(file)
            held.add(href)
            return href
          })
    )
  )
}

/** The page lost its worker. That is no fault of the workflow. */
const lost = new CannotDraw({ reason: "The part of this page that draws has stopped. Reload the page." })
const told = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.mapError(self, (error) => (Schema.is(CannotDraw)(error) ? error : lost))

export class Draw extends Command.Service<Draw>()("docs/export/Draw", {
  args: Order,
  success: Schema.Struct({
    about: About,
    drawn: Drawn,
    /** A picture that a node was to show did not load, or is none. */
    lacksPicture: Schema.Boolean
  }),
  error: CannotDraw,
  // Only the last picture asked for is of interest.
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Orders,
      ({ drawer, subjectOf }) =>
        (order) =>
          told(
            Effect.flatMap(subjectOf(order), ({ about, subject }) =>
              Effect.map(drawer.Draw(subject), (drawn) => ({
                about,
                drawn,
                lacksPicture: subject.shown.length - drawn.unread.length < order.pictures.length
              }))
            )
          )
    )
  )
}

const inFile = String.replaceAll(/[\s\\/:*?"<>|\p{Cc}]+/gu, " ")

/** What the file is called: as the window's tab, without what no file name can have. */
const nameOf = ({ title }: Settings): string =>
  Option.getOrElse(
    Option.liftPredicate(String.trim(inFile(title)), (name) => name !== ""),
    () => "comfyui"
  )

const Pixels = Schema.Struct({ width: Schema.Finite, height: Schema.Finite })

/** The workflow goes in the file the way that ComfyUI's own pictures have it. */
const holding = Effect.fnUntraced(function* (blob: Blob, workflow: EditorWorkflow.EditorWorkflow) {
  const bytes = yield* PngMetadata.embed(yield* HtmlFiles.readAsBytes(blob), { workflow })
  return new Blob([new Uint8Array(bytes)], { type: "image/png" })
})

export class Download extends Command.Service<Download>()("docs/export/Download", {
  args: {
    ...Order.fields,
    format: Schema.Literals(["png", "svg"]),
    /** How many pixels a PNG has. */
    pixels: Pixels,
    holdsWorkflow: Schema.Boolean
  },
  success: Schema.Void,
  error: CannotDraw
}) {
  static readonly layer = this.toLayer(
    Effect.map(Orders, ({ drawer, subjectOf }) =>
      Effect.fnUntraced(function* ({ format, holdsWorkflow, pixels, ...order }) {
        const { subject } = yield* told(subjectOf(order))
        const isSvg = format === "svg"
        const { svg, workflow } = yield* told(drawer.Write({ ...subject, holdsWorkflow: isSvg && holdsWorkflow }))
        const name = `${nameOf(order.settings)}.workflow.${format}`
        if (isSvg) {
          return yield* HtmlFiles.download(new File([svg], name, { type: "image/svg+xml" }))
        }
        const blob = yield* png(svg, pixels)
        // What the canvas gave is a PNG.
        const whole = holdsWorkflow ? yield* Effect.orDie(holding(blob, workflow)) : blob
        return yield* HtmlFiles.download(new File([whole], name, { type: "image/png" }))
      })
    )
  )
}

const noCopy = new CannotDraw({ reason: "This browser did not let the page copy a picture. Download it instead." })

/** Puts the PNG on the clipboard, which holds no more than the picture. */
export class Copy extends Command.Service<Copy>()("docs/export/Copy", {
  args: { ...Order.fields, pixels: Pixels },
  success: Schema.Void,
  error: CannotDraw
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Orders,
      ({ drawer, subjectOf }) =>
        ({ pixels, ...order }) =>
          Effect.gen(function* () {
            const context = yield* Effect.context()
            const drawing = yield* told(
              Effect.flatMap(subjectOf(order), ({ subject }) => drawer.Write({ ...subject, holdsWorkflow: false }))
            ).pipe(
              Effect.flatMap(({ svg }) => png(svg, pixels)),
              Effect.forkChild
            )
            // A browser lets a page write only while it answers a click, so the clipboard gets a promise of the picture.
            const drawn = Fiber.join(drawing)
            const picture = Effect.runPromiseWith(context)(drawn)
            // Without a picture there was nothing to copy, and why is what the drawing says.
            yield* Effect.tryPromise({
              try: () => navigator.clipboard.write([new ClipboardItem({ "image/png": picture })]),
              catch: () => noCopy
            }).pipe(Effect.tapError(() => drawn))
          })
    )
  )
}

/** All that the panel does. */
export const layer = Layer.mergeAll(WakeUp.layer, Draw.layer, Download.layer, Copy.layer, HoldPicture.layer).pipe(
  Layer.provide(Orders.layer)
)
