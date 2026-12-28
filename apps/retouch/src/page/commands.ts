/**
 * What the page asks of its worker, and the messages the answers become.
 *
 * @since 0.0.0
 */
import { Array, Effect, Layer, Schema, String } from "effect"
import { HttpClient } from "effect/http"
import { Command, UiSchema } from "effect/ui"
import { HtmlFiles } from "effect/ui/html"
import { Facts, holdLaid, Progress, Runner, Slow } from "./Runner.ts"
import { Box, Look } from "./Stage.ts"
import { type BenchBroke, Studio } from "./Studio.ts"
import { Trouble } from "./trouble.ts"
import { Way } from "./ways.ts"

/**
 * How the part of a try goes into the photo (`Bench.Surface`).
 *
 * @since 0.0.0
 * @category models
 */
export const Surface = Schema.Literals(["photo", "try"])

/**
 * What a person did to mark the part, in the photo's pixels.
 *
 * @since 0.0.0
 * @category models
 */
export const Mark = Schema.Struct({
  kind: Schema.Literals(["tap", "rub", "loop"]),
  take: Schema.Boolean,
  points: Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite])),
  radius: Schema.Finite
})

/**
 * The part that was marked (`Bench.Pointed`).
 *
 * @since 0.0.0
 * @category models
 */
export const Part = Schema.Struct({
  box: Box,
  around: Schema.Boolean,
  share: Schema.Finite,
  outline: Schema.Array(Schema.Array(Schema.Finite)),
  region: Box,
  softer: Schema.Finite,
  color: Schema.String
})

/**
 * @since 0.0.0
 * @category models
 */
export type Part = typeof Part.Type

const FileType = Schema.Literals(["image/png", "image/jpeg"])

/**
 * What was found in the saved files when they were opened again (`Bench.Saved`).
 *
 * @since 0.0.0
 * @category models
 */
export const Saved = Schema.Struct({
  files: Schema.Finite,
  type: FileType,
  pixels: Schema.Finite,
  own: Schema.Finite,
  different: Schema.Finite,
  most: Schema.Finite,
  version: Schema.Finite
})

/**
 * Everything that can happen on the page.
 *
 * @since 0.0.0
 * @category messages
 */
export const Message = UiSchema.TaggedEnum({
  ChoseFile: { file: Schema.instanceOf(File) },
  ChoseSample: { path: Schema.String, name: Schema.String },
  OpenedPhoto: {
    name: Schema.String,
    /** Where it came from when it is one of the app's own. */
    sample: Schema.NullOr(Schema.String),
    width: Schema.Finite,
    height: Schema.Finite,
    reduced: Schema.Boolean
  },
  FailedOpen: { trouble: Trouble },
  Marked: { mark: Mark },
  PointedAt: { part: Schema.NullOr(Part) },
  ClickedUndoMark: {},
  ClickedClearMarks: {},
  ToggledTakeAway: {},
  UpdatedWords: { words: Schema.String },
  ChoseWay: { way: Way },
  Asked: {},
  ProgressedTry: { id: Schema.String, progress: Progress },
  RelaidTry: { id: Schema.String, facts: Facts },
  ToldSlow: { slow: Schema.Array(Slow) },
  Looked: { look: Schema.NullOr(Look) },
  OpenedTry: { id: Schema.String },
  PressedNumber: { number: Schema.Finite },
  SteppedTry: { by: Schema.Finite },
  ClosedTry: {},
  ThrewOut: { id: Schema.String },
  TookBack: {},
  ToggledLetIn: { id: Schema.String },
  ClickedAgain: { ids: Schema.Array(Schema.String) },
  ClickedWhole: {},
  ToggledOnlyChanged: {},
  HeldOriginal: { held: Schema.Boolean },
  ClickedBack: {},
  ClickedTries: {},
  ClickedOther: {},
  PressedBack: {},
  ClickedLeave: {},
  ClickedStay: {},
  ClickedKeep: { id: Schema.String },
  KeptTry: { version: Schema.Finite, words: Schema.String },
  ChoseVersion: { version: Schema.Finite },
  ShowedVersion: { version: Schema.Finite },
  ClickedSave: { type: FileType },
  ClickedSaveEach: {},
  SavedFile: Saved.fields,
  FailedWork: { trouble: Trouble }
})

/**
 * @since 0.0.0
 * @category messages
 */
export type Message = typeof Message.Type

const broken = ({ message }: { readonly message: string }): Trouble => ({
  what: "That didn't work",
  help: message
})

const opening = Effect.fnUntraced(
  function* (file: Blob, name: string, sample: string | null) {
    const studio = yield* Studio
    const { view, ...facts } = yield* studio.ask("open", file)
    yield* studio.hold("photo", view)
    return Message.OpenedPhoto({ name, sample, ...facts })
  },
  Effect.catchTag("BenchBroke", () =>
    Effect.succeed(
      Message.FailedOpen({
        trouble: { what: "This file can\u2019t be shown", help: "A JPEG, PNG or WebP photo works." }
      })
    )
  )
)

// "shoes.jpg" in navy is "shoes-navy.png". Letters of any language stay, and a long name ends at a word.
const called = (name: string, label: string, type: typeof FileType.Type) => {
  const own = String.replace(name, /\.\w+$/u, "")
  const words = String.replace(String.toLowerCase(label), /[^\p{L}\p{N}]+/gu, " ")
  const more = String.replace(String.trim(String.replace(words, /^(.{1,60})(?: .*)?$/u, "$1")), / /gu, "-")
  return `${own}-${String.isNonEmpty(more) ? more : "retouched"}.${type === "image/png" ? "png" : "jpg"}`
}

const orSay = <A, R>(work: Effect.Effect<A, BenchBroke, R>) =>
  Effect.catchTag(work, "BenchBroke", (error) => Effect.succeed(Message.FailedWork({ trouble: broken(error) })))

/**
 * Opens a file the person chose.
 *
 * @since 0.0.0
 * @category commands
 */
export class OpenFile extends Command.Service<OpenFile>()("retouch/OpenFile", {
  args: { file: Schema.instanceOf(File) },
  success: Message,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<Studio>(),
      (studio) =>
        ({ file }) =>
          Effect.provide(opening(file, file.name, null), studio)
    )
  )
}

/**
 * Opens one of the photos that come with the app.
 *
 * @since 0.0.0
 * @category commands
 */
export class OpenSample extends Command.Service<OpenSample>()("retouch/OpenSample", {
  args: { path: Schema.String, name: Schema.String },
  success: Message,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<Studio | HttpClient.HttpClient>(),
      (services) =>
        ({ name, path }) =>
          HttpClient.get(path).pipe(
            Effect.flatMap((answer) => answer.arrayBuffer),
            Effect.flatMap((bytes) => opening(new Blob([bytes]), name, path)),
            Effect.catchTag("HttpClientError", (error) =>
              Effect.succeed(Message.FailedOpen({ trouble: broken(error) }))
            ),
            Effect.provide(services)
          )
    )
  )
}

/**
 * Finds the part that the marks take.
 *
 * @since 0.0.0
 * @category commands
 */
export class PointAt extends Command.Service<PointAt>()("retouch/PointAt", {
  args: { marks: Schema.Array(Mark), pixels: Schema.Finite, around: Schema.Boolean },
  success: Message,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const studio = yield* Studio
      return Effect.fnUntraced(function* ({ around, marks, pixels }) {
        return Message.PointedAt({ part: yield* studio.ask("point", marks, pixels, around) })
      }, orSay)
    })
  )
}

/**
 * Lays a try into the photo again, with other surface or with more of it let in.
 *
 * @since 0.0.0
 * @category commands
 */
export class LayAgain extends Command.Service<LayAgain>()("retouch/LayAgain", {
  args: { id: Schema.String, surface: Surface, letIn: Schema.Array(Box) },
  success: Message
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const studio = yield* Studio
      return Effect.fnUntraced(function* ({ id, letIn, surface }) {
        const laid = yield* studio.ask("again", id, surface, letIn)
        return Message.RelaidTry({ id, facts: yield* holdLaid(studio, id, laid) })
      }, orSay)
    })
  )
}

/**
 * Makes a try the photo.
 *
 * @since 0.0.0
 * @category commands
 */
export class KeepTry extends Command.Service<KeepTry>()("retouch/KeepTry", {
  args: { id: Schema.String, version: Schema.Finite, words: Schema.String },
  success: Message
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const studio = yield* Studio
      return Effect.fnUntraced(function* ({ id, version, words }) {
        const { view } = yield* studio.ask("keep", id, version)
        yield* studio.hold("photo", view)
        return Message.KeptTry({ version, words })
      }, orSay)
    })
  )
}

/**
 * Goes back to the photo as it was, or on to a later one.
 *
 * @since 0.0.0
 * @category commands
 */
export class ShowVersion extends Command.Service<ShowVersion>()("retouch/ShowVersion", {
  args: { version: Schema.Finite },
  success: Message,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const studio = yield* Studio
      return Effect.fnUntraced(function* ({ version }) {
        const { view } = yield* studio.ask("show", version)
        yield* studio.hold("photo", view)
        return Message.ShowedVersion({ version })
      }, orSay)
    })
  )
}

/**
 * Lets go of the pictures of tries that nobody can come back to. A large photo's
 * take a hundred megabytes and more for each try.
 *
 * @since 0.0.0
 * @category commands
 */
export class Forget extends Command.Service<Forget>()("retouch/Forget", {
  args: { ids: Schema.Array(Schema.String) }
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const studio = yield* Studio
      return Effect.fnUntraced(function* ({ ids }) {
        const dropped = Effect.forEach(ids, (id) =>
          Effect.forEach(["patch", "changed", "sketch"], (kind) => studio.drop(`${kind}:${id}`))
        )
        yield* dropped
        // A worker that broke has forgotten them already.
        yield* Effect.ignore(studio.ask("forget", ids))
        // One that was being laid in again has brought its pictures once more by now.
        yield* dropped
      })
    })
  )
}

/**
 * Writes the photo as it is now to a file, and reads the file again to say how much
 * of it is the first photo's, and whether it is what the page shows.
 *
 * @since 0.0.0
 * @category commands
 */
export class SaveFile extends Command.Service<SaveFile>()("retouch/SaveFile", {
  args: { name: Schema.String, label: Schema.String, type: FileType, version: Schema.Finite },
  success: Message
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const studio = yield* Studio
      return Effect.fnUntraced(function* ({ label, name, type, version }) {
        const { file, ...checked } = yield* studio.ask("save", type, null)
        yield* HtmlFiles.download(new File([file], called(name, label, type), { type }))
        return Message.SavedFile({ files: 1, type, version, ...checked })
      }, orSay)
    })
  )
}

/**
 * Writes the photo to a file once for each of some tries, with that try in it:
 * one product in all its colours.
 *
 * @since 0.0.0
 * @category commands
 */
export class SaveEach extends Command.Service<SaveEach>()("retouch/SaveEach", {
  args: {
    name: Schema.String,
    tries: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
    version: Schema.Finite
  },
  success: Message
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const studio = yield* Studio
      return Effect.fnUntraced(function* ({ name, tries, version }) {
        const saved = yield* Effect.forEach(
          tries,
          Effect.fnUntraced(function* ({ id, label }) {
            const { file, ...checked } = yield* studio.ask("save", "image/png", id)
            yield* HtmlFiles.download(new File([file], called(name, label, "image/png"), { type: file.type }))
            return checked
          })
        )
        return Message.SavedFile({
          files: saved.length,
          type: "image/png",
          version,
          pixels: Array.reduce(saved, Infinity, (least, { pixels }) => Math.min(least, pixels)),
          own: Array.reduce(saved, Infinity, (least, { own }) => Math.min(least, own)),
          different: Array.reduce(saved, 0, (sum, { different }) => sum + different),
          most: Array.reduce(saved, 0, (highest, { most }) => Math.max(highest, most))
        })
      }, orSay)
    })
  )
}

/**
 * Asks which tries took long and why, now that there is another one to compare them with.
 *
 * @since 0.0.0
 * @category commands
 */
export class AskSlow extends Command.Service<AskSlow>()("retouch/AskSlow", {
  success: Message,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(Runner, (runner) => () => Effect.map(runner.slow, (slow) => Message.ToldSlow({ slow })))
  )
}

/**
 * Everything the page asks of its worker, and of what it knows about its runs.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = Layer.mergeAll(
  OpenFile.layer,
  OpenSample.layer,
  PointAt.layer,
  LayAgain.layer,
  KeepTry.layer,
  ShowVersion.layer,
  Forget.layer,
  SaveFile.layer,
  SaveEach.layer,
  AskSlow.layer
)
