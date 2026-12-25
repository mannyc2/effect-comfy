/**
 * `comfy draw <workflow>`: draws a workflow with the nodes of ComfyUI's editor,
 * as a PNG or an SVG to share, without a browser. It writes `--out`, or else
 * `<name>.workflow.png` in this folder, and prints the name, or with `--copy`
 * puts the image on the clipboard.
 *
 * It lays the workflow out anew, so that it can be read in a picture, and leaves
 * out the notes of its author, which are about the places the nodes had, unless
 * asked for with `--notes` or by name. `--layout saved` shows it as it opens in
 * the editor, notes and all. The workflow kept in the image is the author's in any
 * layout, and only the part that is drawn with `--only` and `--subgraph`.
 *
 * Where the size asked for would leave the text of the nodes too small to read, it
 * draws each as a small tile instead (`--look overview`), and says so. `--look
 * nodes2` always draws them whole.
 *
 * `--card` draws the picture that the workflow made, large, with the prompt, the
 * models and the settings that made it, which it reads from what ComfyUI ran. The
 * workflow is a small sketch there, and in the file only with `--embed`.
 *
 * `--only` draws some of its nodes and groups as if they were the workflow, and
 * `--subgraph` what is in one of its subgraphs. `--highlight` and `--ids` point
 * at nodes, and one that a job stopped at is marked as in the editor.
 *
 * A workflow does not say what the values it saved are called: that is in the
 * definitions of its node classes. They come from `--object-info`, or else from
 * ComfyUI. Without either the command draws what the file does say.
 *
 * `COMFY_DRAW_LAYOUT`, `COMFY_DRAW_LOOK`, `COMFY_DRAW_THEME`, `COMFY_DRAW_SIZE`,
 * `COMFY_DRAW_CAPTION`, `COMFY_DRAW_BACKDROP`, `COMFY_DRAW_PADDING` and
 * `COMFY_DRAW_FONT` are what the flags of those names are when they are left out.
 */
import {
  Array,
  Config,
  Console,
  Effect,
  FileSystem,
  Option,
  Path,
  Record,
  Schema,
  type Scope,
  type Stdio,
  String,
  Struct
} from "effect"
import { Command, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import { RpcClient } from "effect/rpc"
import { type ComfyClient, ComfyError } from "effect-comfy"
import type { RpcCli } from "effect-comfy/cli"
import { Backdrop, Card, Fonts, Frame, Layout, Look, Theme, WorkflowView } from "effect-comfy/draw"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import * as Clipboard from "../internal/clipboard.ts"
import * as CardOf from "../internal/drawCard.ts"
import * as Image from "../internal/drawImage.ts"
import * as Pictures from "../internal/drawPictures.ts"
import * as Source from "../internal/drawSource.ts"
import { nodeClasses } from "../internal/nodeClasses.ts"
import { objectInfoFlag } from "../internal/objectInfo.ts"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import { about, safe, safeLines, Unusable } from "../internal/unusable.ts"
import { workflowArgument } from "../internal/workflows.ts"

// A file to write, and what its name says to write in it.
interface Target {
  readonly file: string
  readonly format: Image.Format
}

const parseTarget = (file: string): Option.Option<Target> =>
  Option.map(Option.fromNullishOr(/\.(?:png|(svg))$/iu.exec(file)), ([, svg]) => ({
    file,
    format: svg === undefined ? "png" : "svg"
  }))

// `1200x630`, or the name of a size.
const parseSize = (text: string): Option.Option<Frame.Size> =>
  Option.orElse(
    Option.map(Option.fromNullishOr(/^([1-9]\d{1,3})x([1-9]\d{1,3})$/u.exec(text)), ([, width, height]) => ({
      width: Number(width),
      height: Number(height)
    })),
    () => Record.get<string, Frame.Size>(Frame.sizes, text)
  )

const backdrops: Readonly<Record<string, Backdrop.Backdrop>> = {
  picture: Backdrop.picture(),
  aurora: Backdrop.aurora(),
  gradient: Backdrop.gradient(),
  dots: Backdrop.dots,
  blueprint: Backdrop.blueprint,
  none: Backdrop.none
}

const backdropNames = Array.join(Record.keys(backdrops), ", ")

// The name of a backdrop, or colors for a gradient, or for an aurora with its
// name before them: `aurora:#b39ddb,#64b5f6`.
const parseBackdrop = (text: string): Option.Option<Backdrop.Backdrop> =>
  Option.orElse(Record.get(backdrops, text), () => {
    const isAurora = String.startsWith(text, "aurora:")
    const colors = Array.map(String.split(isAurora ? String.slice(text, "aurora:".length) : text, ","), (each) =>
      String.trim(each)
    )
    return Array.every(colors, (each) => /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu.test(each))
      ? Option.some(isAurora ? Backdrop.aurora(colors) : Backdrop.gradient(colors))
      : Option.none()
  })

const sizes = Array.join(Record.keys(Frame.sizes), ", ")

const looks = { nodes2: Look.nodes2, classic: Look.classic, overview: Look.overview }
const LookName = Schema.Literals(Struct.keys(looks))

const layouts = {
  tidy: Layout.tidy,
  steps: Layout.steps,
  rows: Layout.rows,
  cards: Layout.cards,
  saved: Layout.saved
}
const LayoutName = Schema.Literals(Struct.keys(layouts))

const flags = {
  workflow: workflowArgument(
    "workflow",
    "A workflow file (either format, or a PNG that ComfyUI saved), - for one on stdin, saved:<path> for one saved in ComfyUI, or job:<id> for one that ComfyUI ran, with the pictures it made (job:last for the newest, whoever asked for it). One that ComfyUI has is drawn with the pictures that its nodes load too"
  ),
  out: Flag.File("out").pipe(
    Flag.filterMap(
      (file) => parseTarget(file),
      () => "a file name that ends in .png or .svg"
    ),
    Flag.withDescription(
      "Write the image to this .png or .svg (default: <name>.workflow.png in this folder, or <name>.card.png for a --card). An .svg has the pictures in it at their full size"
    ),
    Flag.optional
  ),
  copy: Flag.Boolean("copy").pipe(
    Flag.withDescription("Put the image on the clipboard, and write it to a file only with --out too"),
    Flag.withDefault(false)
  ),
  only: Flag.String("only").pipe(
    Flag.withMetavar("node"),
    Flag.withDescription(
      "Draw only this node or group, and what is in the group, by its id or title; repeat for more. The image then holds only that part of the workflow"
    ),
    Flag.atLeast(0)
  ),
  subgraph: Flag.String("subgraph").pipe(
    Flag.withMetavar("node"),
    Flag.withDescription(
      "Draw what is in this subgraph, by the id (12, or 12:5 for one in that) or title of its node. The image then holds only that subgraph"
    ),
    Flag.optional
  ),
  highlight: Flag.String("highlight").pipe(
    Flag.withMetavar("node"),
    Flag.withDescription("Fade all but this node or group, by its id or title; repeat for more"),
    Flag.atLeast(0)
  ),
  ids: Flag.Boolean("ids").pipe(
    Flag.withDescription("Show the id of each node on a badge above it"),
    Flag.withDefault(false)
  ),
  layout: Flag.Literals("layout", LayoutName.literals).pipe(
    Flag.withDescription(
      "Where the nodes go: tidy (default) for the easiest to read, steps for one column a step, rows for several rows, cards for nodes with labels in place of links, or saved for where the workflow has them, as one with more than 1,000 nodes and links always is"
    ),
    Flag.withFallbackConfig(Config.schema(LayoutName, "COMFY_DRAW_LAYOUT")),
    Flag.withDefault("tidy")
  ),
  notes: Flag.Boolean("notes").pipe(
    Flag.withDescription("Show the workflow's notes in a new layout too (--layout saved always does)"),
    Flag.withDefault(false)
  ),
  look: Flag.Literals("look", LookName.literals).pipe(
    Flag.withDescription(
      "How the nodes look: nodes2 for Nodes 2.0, classic for the classic canvas, or overview for each as a tile with its title and the value that tells most of it (default: nodes2, or overview where --size would leave the text of that too small to read)"
    ),
    Flag.withFallbackConfig(Config.schema(LookName, "COMFY_DRAW_LOOK")),
    Flag.optional
  ),
  theme: Flag.String("theme").pipe(
    Flag.withDescription("dark (default), light, or a theme file exported from ComfyUI's Settings > Appearance"),
    Flag.withFallbackConfig(Config.String("COMFY_DRAW_THEME")),
    Flag.withDefault("dark")
  ),
  size: Flag.String("size").pipe(
    Flag.withFallbackConfig(Config.String("COMFY_DRAW_SIZE")),
    Flag.filterMap(
      (text) => parseSize(text),
      () => `${sizes}, or pixels as 1200x630`
    ),
    Flag.withDescription(`Fit the image in this size: ${sizes}, or pixels as 1200x630 (default: what it needs)`),
    Flag.optional
  ),
  scale: Flag.Finite("scale").pipe(
    Flag.filter(
      (scale) => scale > 0,
      () => "a number above 0"
    ),
    Flag.withDescription("How many times that size a PNG is, along each side (default 2, less for a very large one)"),
    Flag.optional
  ),
  title: Flag.String("title").pipe(
    Flag.withDescription(
      "What the window's tab says (default: the workflow's file name), or a line above what a --card tells (default: none)"
    ),
    Flag.optional
  ),
  caption: Flag.String("caption").pipe(
    Flag.withDescription("Words at the right of the window's bar, or at the end of a --card"),
    Flag.withFallbackConfig(Config.String("COMFY_DRAW_CAPTION")),
    Flag.withDefault("")
  ),
  backdrop: Flag.String("backdrop").pipe(
    Flag.withFallbackConfig(Config.String("COMFY_DRAW_BACKDROP")),
    Flag.filterMap(
      (text) => parseBackdrop(text),
      () => `${backdropNames}, or one or more colors as "#b39ddb,#64b5f6"`
    ),
    Flag.withDescription(
      `What is behind the window: ${backdropNames}, or colors as "#b39ddb,#64b5f6", for soft lights "aurora:#b39ddb,#64b5f6" (default: the picture that the workflow made, blurred, or else a gradient in the theme's colors)`
    ),
    Flag.withDefault(Backdrop.picture())
  ),
  padding: Flag.Finite("padding").pipe(
    Flag.withFallbackConfig(Config.Finite("COMFY_DRAW_PADDING")),
    Flag.filter(
      (padding) => padding >= 0,
      () => "a number, 0 or more"
    ),
    Flag.withDescription(
      "How much of the backdrop is around the window (default 64, or down to 32 where the text would be too small to read)"
    ),
    Flag.optional
  ),
  bare: Flag.Boolean("bare").pipe(
    Flag.withDescription("Draw just the canvas, without a window and its backdrop"),
    Flag.withDefault(false)
  ),
  transparent: Flag.Boolean("transparent").pipe(
    Flag.withDescription("Draw just the nodes, without a canvas behind them"),
    Flag.withDefault(false)
  ),
  picture: Flag.String("picture").pipe(
    Flag.withDescription(
      "Show this picture on the node that saved it, or on another as <node id>=<file>; repeat for more. A --card shows up to four of these in place of the workflow's own"
    ),
    Flag.atLeast(0)
  ),
  card: Flag.Boolean("card").pipe(
    Flag.withDescription(
      "Draw a card with the picture that the workflow made, large, and the prompt, models and settings that made it, over a small sketch of the workflow. The image has no workflow in it unless you pass --embed"
    ),
    Flag.withDefault(false)
  ),
  hide: Flag.Literals("hide", CardOf.Part.literals).pipe(
    Flag.withDescription("Leave this off the card: prompt, models, loras, settings, seed or workflow; repeat for more"),
    Flag.atLeast(0)
  ),
  objectInfo: objectInfoFlag,
  font: Flag.File("font").pipe(
    Flag.withDescription("A TrueType or OpenType file for Chinese, Japanese and Korean text (default: the system's)"),
    Flag.withFallbackConfig(Config.String("COMFY_DRAW_FONT")),
    Flag.optional
  ),
  embed: Flag.Boolean("embed").pipe(
    Flag.withDescription(
      "Keep the workflow in the image, so that ComfyUI opens it (default, but not for a --card; --no-embed leaves it out)"
    ),
    Flag.optional
  )
}

type Input = Command.Command.Config.Infer<typeof flags>

// What goes together only by mistake.
const refuseMixed = ({
  bare,
  card,
  embed,
  hide,
  only,
  subgraph,
  transparent
}: Input): Effect.Effect<void, Unusable> => {
  const hides = Array.isReadonlyArrayNonEmpty(hide)
  if (card && (Array.isReadonlyArrayNonEmpty(only) || Option.isSome(subgraph))) {
    return new Unusable({
      given: Option.isSome(subgraph) ? "--subgraph" : "--only",
      reason: "A --card tells what made the picture in all of the workflow. --hide leaves things off it"
    })
  }
  return card && (bare || transparent)
    ? new Unusable({
        given: bare ? "--bare" : "--transparent",
        reason: "This is for a drawing of the nodes alone, which a --card is not"
      })
    : hides && !card
      ? new Unusable({ given: "--hide", reason: "This leaves something off a card. Pass --card too" })
      : hides && Option.contains(embed, true)
        ? new Unusable({
            given: "--embed",
            reason: "The workflow in the file would have all that --hide leaves off the card"
          })
        : Effect.void
}

// The file for the text that the library's own typefaces lack, wherever it is named.
const fontsOf = Effect.fnUntraced(function* (font: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem
  return yield* Option.match(font, {
    onNone: () => Fonts.systemFiles,
    onSome: (file) => Effect.as(about(file)(fs.access(file, { readable: true })), { wide: font, korean: font })
  })
})

const isRequestError = Schema.is(ComfyError.ComfyRequestError)

const readTheme = Effect.fnUntraced(function* (name: string) {
  const fs = yield* FileSystem.FileSystem
  return yield* Option.match(Record.get<string, Theme.Theme>({ dark: Theme.dark, light: Theme.light }, name), {
    onNone: () =>
      about(name)(
        Effect.flatMap(
          Effect.flatMap(fs.readFileString(name), (text) => Source.decodeJson(text)),
          (file) => Theme.fromFile(file)
        )
      ),
    onSome: (theme) => Effect.succeed(theme)
  })
})

const warnOfLosses = Effect.fnUntraced(function* (lost: ReadonlyArray<EditorWorkflow.Problem>) {
  if (Array.isReadonlyArrayNonEmpty(lost)) {
    const lines = Array.map(lost, (problem) => safe(EditorWorkflow.describeProblem(problem)))
    yield* Console.error(
      `The picture is without some of this workflow, which the editor has no place for:\n${Array.join(lines, "\n")}`
    )
  }
})

const warnOfGuesses = Effect.fnUntraced(function* ({ guessed, unfit }: WorkflowView.WorkflowView) {
  if (Array.isReadonlyArrayNonEmpty(guessed)) {
    yield* Console.error(
      `Some values are drawn without their names, for lack of the definition of ${Array.join(
        Array.map(guessed, (name) => safe(name)),
        ", "
      )}. ${Source.remedy}`
    )
  }
  if (Array.isReadonlyArrayNonEmpty(unfit)) {
    yield* Console.error(
      `The widgets of ${Array.join(
        Array.map(unfit, (name) => safe(name)),
        ", "
      )} are a guess: the workflow saved other values for them than their definitions have widgets for.`
    )
  }
})

// ComfyUI saves a key as any other value and shows it, and so does a drawing. With the
// workflow in the file, so are those in its subgraphs, which the picture does not show.
// The whole workflow tells which they are, also when only a part of it is drawn.
const warnOfSecrets = Effect.fnUntraced(function* (
  whole: EditorWorkflow.EditorWorkflow,
  view: WorkflowView.WorkflowView,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  embed: boolean
) {
  const shown = Array.map(view.nodes, ({ id, kind }) =>
    Option.match(view.inside, {
      onNone: () => id,
      onSome: (inside) => (kind === "Inputs" ? inside.id : `${inside.id}:${id}`)
    })
  )
  // The nodes of the file, each with what is in it.
  const kept = Option.match(view.inside, {
    onNone: () => Array.map(view.workflow.nodes, ({ id }) => `${id}`),
    onSome: ({ id }) => [id]
  })
  const isKept = (nodeId: string) =>
    embed && Array.some(kept, (id) => nodeId === id || String.startsWith(nodeId, `${id}:`))
  yield* Effect.forEach(
    Array.filter(
      yield* WorkflowView.secrets(whole, specs),
      ({ nodeId }) => isKept(nodeId) || Array.contains(shown, nodeId)
    ),
    ({ name, nodeId }) =>
      Console.error(
        `Node ${safe(nodeId)} has a value for ${safe(name)}. Look whether it is a key before you share this.`
      ),
    { discard: true }
  )
})

// The view without its notes, when it is laid out anew and nobody asked for one:
// with `--notes`, or by a name that `--only` or `--highlight` has.
const withNotesAsked = Effect.fnUntraced(function* (
  view: WorkflowView.WorkflowView,
  { highlight, layout, notes, only }: Pick<Input, "highlight" | "layout" | "notes" | "only">,
  embed: boolean
) {
  const all = Array.filter(view.nodes, (node) => WorkflowView.isNote(node))
  const isAsked =
    layout === "saved" ||
    notes ||
    Array.isReadonlyArrayNonEmpty(only) ||
    (Array.isReadonlyArrayNonEmpty(highlight) && Array.some(all, ({ faded }) => !faded)) ||
    all.length === view.nodes.length
  if (isAsked || all.length === 0) {
    return view
  }
  const [what, they] = all.length === 1 ? ["note", "it"] : [`${all.length} notes`, "them"]
  yield* Console.error(
    `The picture does not show the workflow's ${what}. Show ${they} with --notes.${
      embed ? ` The workflow in the file still has ${they}, unless you pass --no-embed.` : ""
    }`
  )
  return WorkflowView.withoutNotes(view)
})

// What there is to draw: the workflow, or some of it, or what is in a subgraph.
const viewOf = Effect.fnUntraced(function* (
  workflow: EditorWorkflow.EditorWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  { only, subgraph }: { readonly only: ReadonlyArray<string>; readonly subgraph: Option.Option<string> }
) {
  const view = Array.isReadonlyArrayNonEmpty(only)
    ? yield* WorkflowView.makePart(workflow, specs, only)
    : yield* WorkflowView.make(workflow, specs)
  return yield* Option.match(subgraph, {
    onNone: () => Effect.succeed(view),
    onSome: (name) => WorkflowView.makeInside(view.workflow, specs, name)
  })
})

// What the editor's own tab says of a subgraph is its title. The name of the
// workflow goes before that here, as in the path above the editor's canvas.
const titleOf = (workflow: Option.Option<string>, { inside }: WorkflowView.WorkflowView): Option.Option<string> =>
  Option.liftPredicate(
    Array.join(Array.getSomes([workflow, Option.map(inside, ({ title }) => title)]), " \u{203a} "),
    (title) => title !== ""
  )

/**
 * The command. It builds `client` once, and only when it asks ComfyUI for the
 * workflow or for node definitions. A drawing can do without the definitions,
 * so a ComfyUI that does not answer is no failure when the workflow is a file.
 * What it declares otherwise, as when it has no such job, is printed as JSON.
 */
export const draw = <E, R, EH = never, RH = never>(
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
): Subcommand<
  "draw",
  Unusable | Image.NotDrawn | Clipboard.NotCopied | RpcCli.ProcedureFailed | Schema.SchemaError | E | EH,
  | FileSystem.FileSystem
  | Path.Path
  | Stdio.Stdio
  | ChildProcessSpawner.ChildProcessSpawner
  | Exclude<R, Scope.Scope>
  | RH
> => {
  const program = Effect.fnUntraced(function* <E2, R2>(
    input: Input,
    place: Source.Place,
    comfy: Effect.Effect<ComfyClient.ComfyClient["Service"], E2, R2>
  ) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* refuseMixed(input)
    // A card is made to be shown to others, so it has the workflow in it only when that is asked for.
    const embed = Option.getOrElse(input.embed, () => !input.card)
    const source = yield* Source.read(place, comfy)
    const theme = yield* readTheme(input.theme)
    const read = yield* Source.decode(source)
    const specs = NodeSpec.fromObjectInfo(
      yield* nodeClasses(Source.classTypes(read), input.objectInfo, comfy).pipe(
        Effect.catchIf(
          (error) => isRequestError(error),
          ({ message }) => Effect.as(Console.error(safeLines(message)), {})
        )
      )
    )
    const { editor, lost } = yield* Source.toEditor(source, read, specs)
    const here = <A, E3 extends { readonly message: string }, R3>(self: Effect.Effect<A, E3, R3>) =>
      about(source.given)(Effect.mapError(self, ({ message }) => ({ message: safe(message) })))
    const view = yield* here(viewOf(editor, specs, input))
    const drawing = {
      theme,
      size: Option.getOrUndefined(input.size),
      scale: Option.getOrUndefined(input.scale),
      embed
    }
    const card = Effect.gen(function* () {
      if (embed) {
        yield* warnOfSecrets(editor, view, specs, embed)
      }
      const shown = yield* CardOf.gather({
        source,
        read,
        editor,
        view,
        specs,
        given: input.picture,
        hidden: input.hide,
        embed,
        comfy
      })
      const frame = Card.frame({
        ...shown,
        title: Option.getOrUndefined(input.title),
        caption: input.caption,
        backdrop: input.backdrop
      })
      return {
        view: Card.outline(view, theme),
        options: { ...drawing, layout: Layout.tidy, look: Look.overview, frame }
      }
    })
    const nodes = Effect.gen(function* () {
      yield* warnOfLosses(lost)
      yield* warnOfGuesses(view)
      yield* warnOfSecrets(editor, view, specs, embed)
      const pictures = yield* Pictures.gather({ source, view, specs, given: input.picture, comfy })
      const marked = Option.match(source.failed, {
        onNone: () => WorkflowView.withPictures(view, pictures),
        onSome: (node) => WorkflowView.withFailure(WorkflowView.withPictures(view, pictures), node)
      })
      const lit = Array.isReadonlyArrayNonEmpty(input.highlight)
        ? yield* here(WorkflowView.withHighlight(marked, input.highlight))
        : marked
      const kept = yield* withNotesAsked(lit, input, embed)
      return {
        view: input.ids ? WorkflowView.withIds(kept) : kept,
        options: {
          ...drawing,
          layout: layouts[input.layout],
          look: Option.getOrUndefined(Option.map(input.look, (name) => looks[name])),
          frame: input.transparent
            ? Frame.transparent
            : input.bare
              ? Frame.none
              : Frame.window({
                  title: Option.getOrUndefined(Option.orElse(input.title, () => titleOf(source.title, view))),
                  caption: input.caption,
                  backdrop: input.backdrop,
                  padding: Option.getOrUndefined(input.padding)
                })
        }
      }
    })
    const { options, view: shown } = yield* input.card ? card : nodes
    const files = yield* fontsOf(input.font)
    const out = Option.orElse(input.out, () =>
      input.copy ? Option.none() : parseTarget(`${source.name}.${input.card ? "card" : "workflow"}.png`)
    )
    const isSvg = Option.exists(out, ({ format }) => format === "svg")
    // The clipboard takes a PNG, which can be the one that is written too.
    const { png, svg } = yield* Image.draw(shown, options, { files, png: input.copy || !isSvg, svg: isSvg })
    if (Option.isSome(out)) {
      const { file } = out.value
      const bytes = Option.getOrThrow(isSvg ? svg : png)
      yield* about(file)(
        Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFile(file, bytes))
      )
      yield* Console.log(file)
    }
    if (input.copy) {
      yield* Clipboard.copyPng(Option.getOrThrow(png))
      yield* Console.error(`The image is on the clipboard${embed ? ", with the workflow in it" : ""}.`)
    }
  })
  return Command.make(
    "draw",
    flags,
    Effect.fnUntraced(
      function* (input) {
        const place = Source.placeOf(input.workflow)
        if (!Source.isServed(place) && Option.isSome(input.objectInfo)) {
          return yield* program(input, place, client)
        }
        const calling = Effect.flatMap(client, (comfy) => program(input, place, Effect.succeed(comfy)))
        return yield* headers === undefined
          ? calling
          : Effect.provideServiceEffect(calling, RpcClient.CurrentHeaders, headers)
      },
      Effect.scoped,
      Effect.catchIf(
        (error) => isDeclared(error),
        (error) => printDeclared(error, "draw")
      )
    )
  ).pipe(Command.withDescription("Draw a workflow as an image to share, with the nodes of ComfyUI's editor."))
}
