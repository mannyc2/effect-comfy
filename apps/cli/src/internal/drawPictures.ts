/**
 * The pictures a drawing shows on its nodes: those given with `--picture`, the
 * image the workflow was read from, and on a ComfyUI that has them, what a
 * job's nodes made and what its nodes load.
 */
import { Array, Console, Effect, FileSystem, Option, Path, Record, String } from "effect"
import { type ComfyClient, ComfySchema } from "effect-comfy"
import { WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { NodeSpec } from "effect-comfy/workflow"
import type { Source } from "./drawSource.ts"
import { about, safe, Unusable } from "./unusable.ts"

type Client = ComfyClient.ComfyClient["Service"]

/** Pictures by the id ComfyUI has for the node of each. */
export type Pictures = Readonly<Record<string, WorkflowView.Picture>>

// A picture's file, and the id ComfyUI has for the node to show it on when it
// was named.
interface Given {
  readonly node: Option.Option<string>
  readonly file: string
}

// `<node id>=<file>` when a node has that id, or it is a number and so can be
// nothing else. Otherwise all of it is the name of a file, which can have a `=`
// in it too.
export const parse = (view: WorkflowView.WorkflowView, text: string): Given =>
  Option.fromNullishOr(/^([^=/\\]+)=(.+)$/su.exec(text)).pipe(
    Option.filter(([, node = ""]) => /^\d+(?::\d+)*$/u.test(node) || Option.isSome(WorkflowView.nodeFor(view, node))),
    Option.match({
      onNone: () => ({ node: Option.none(), file: text }),
      onSome: ([, node = "", file = ""]) => ({ node: Option.some(node), file })
    })
  )

const textOf = (node: WorkflowView.Node, name: string): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(node.widgets, (widget) => widget.name === name && !widget.linked),
    ({ kind }) =>
      WorkflowView.WidgetKind.$is("Text")(kind) || WorkflowView.WidgetKind.$is("Choice")(kind)
        ? Option.some(kind.text)
        : Option.none()
  )

// What a node starts the names of its files with, without their folder.
const prefixOf = (node: WorkflowView.Node): Option.Option<string> =>
  Option.map(textOf(node, "filename_prefix"), (prefix) => Array.lastNonEmpty(String.split(prefix, /[\\/]/u)))

// Whether a node saves the images it is given. Without its definition only
// ComfyUI's own is known to.
const saves = (node: WorkflowView.Node): boolean =>
  node.mode === "Active" &&
  Array.some(node.inputs, ({ type }) => type === "IMAGE") &&
  (node.classType === "SaveImage" || Option.isSome(prefixOf(node)))

// The ids of the nodes that may have saved an image called `name`: those whose
// files start the way it does, or else, for one that was renamed, all that save
// images.
const saversOf = (view: WorkflowView.WorkflowView, name: string): ReadonlyArray<string> => {
  const savers = Array.filter(view.nodes, (node) => saves(node))
  const named = Array.filter(savers, (node) =>
    Option.exists(prefixOf(node), (prefix) => String.startsWith(name, prefix))
  )
  return Array.map(Array.isReadonlyArrayNonEmpty(named) ? named : savers, ({ id }) => id)
}

// The one node a picture is of. When that could be several, or is none, the
// picture is left out and said to be.
const placed = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, name: string, file: string) {
  const ids = saversOf(view, name)
  const [id, ...others] = ids
  if (id !== undefined && !Array.isReadonlyArrayNonEmpty(others)) {
    return Option.some(id)
  }
  const shown = Array.map(ids, (each) => safe(each))
  const why = id === undefined ? "no node saves images" : `nodes ${Array.join(shown, ", ")} may have saved it`
  yield* Console.error(
    `Left ${safe(name)} out: ${why}. Name one with --picture ${safe(id ?? "<node id>")}=${safe(file)}`
  )
  return Option.none<string>()
})

// The image that a workflow was read from, on the node that saved it.
const ofImage = Effect.fnUntraced(function* (
  view: WorkflowView.WorkflowView,
  file: string,
  picture: WorkflowView.Picture
) {
  const path = yield* Path.Path
  const id = yield* placed(view, path.basename(file), file)
  return Option.match(id, { onNone: (): Pictures => ({}), onSome: (node): Pictures => ({ [node]: picture }) })
})

// The pictures given as files, each for its node or for the one that saved it.
// One for a node that is not drawn is a mistake in the command.
const ofFiles = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, given: ReadonlyArray<Given>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const shown = yield* Effect.forEach(given, ({ file, node }) =>
    Effect.gen(function* () {
      const picture = WorkflowView.picture(yield* about(file)(fs.readFile(file)))
      if (Option.isNone(picture)) {
        return yield* new Unusable({ given: file, reason: "This is not a PNG, JPEG, GIF, WebP or AVIF picture" })
      }
      if (Option.exists(node, (id) => Option.isNone(WorkflowView.nodeFor(view, id)))) {
        return yield* new Unusable({
          given: file,
          reason: `The drawing has no node ${Option.getOrThrow(node)} to show this on`
        })
      }
      const id = Option.isSome(node) ? node : yield* placed(view, path.basename(file), file)
      return Option.map(id, (each) => [each, picture.value] as const)
    })
  )
  return Record.fromEntries(Array.getSomes(shown))
})

// A picture that ComfyUI has, which it writes anew as a PNG when it is of a kind
// that a PNG cannot show. A drawing can do without one that is gone, as previews
// are once ComfyUI restarts, so that is said and no more.
export const fetched = (
  comfy: Client,
  file: ComfySchema.ImageRef
): Effect.Effect<Option.Option<WorkflowView.Picture>> =>
  Effect.gen(function* () {
    const own = WorkflowView.picture(yield* comfy("GetImage", file))
    return Option.exists(own, (picture) => WorkflowImage.fitsPng(picture))
      ? own
      : WorkflowView.picture(yield* comfy("GetImage", { ...file, channel: "rgb" }))
  }).pipe(
    Effect.catchTag("ComfyRequestError", ({ message }) =>
      Effect.as(Console.error(`Left ${safe(ComfySchema.filePath(file))} out: ${safe(message)}`), Option.none())
    )
  )

// One picture for each node, whatever else there is for it.
const fetchAll = (comfy: Client, files: ReadonlyArray<readonly [node: string, file: ComfySchema.ImageRef]>) =>
  Effect.map(
    Effect.forEach(
      Record.toEntries(Record.fromEntries(files)),
      ([node, file]) =>
        Effect.map(fetched(comfy, file), (picture) => Option.map(picture, (each) => [node, each] as const)),
      { concurrency: 4 }
    ),
    (pictures): Pictures => Record.fromEntries(Array.getSomes(pictures))
  )

export const isPicture = ({ filename }: ComfySchema.ImageRef): boolean =>
  /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?)$/iu.test(filename)

// What a job's nodes made that are drawn, or are in a subgraph that is: the
// first picture of each.
const ofOutputs = (comfy: Client, view: WorkflowView.WorkflowView, outputs: ComfySchema.Outputs) =>
  fetchAll(
    comfy,
    Array.getSomes(
      Array.map(Record.keys(outputs), (id) =>
        Option.all([
          WorkflowView.nodeFor(view, id),
          Array.findFirst(ComfySchema.imagesOf(outputs, { nodeId: id }), (file) => isPicture(file))
        ])
      )
    )
  )

// The pictures its nodes load from ComfyUI's folders, as `LoadImage` does.
const ofInputs = (comfy: Client, view: WorkflowView.WorkflowView, specs: Readonly<Record<string, NodeSpec.NodeSpec>>) =>
  fetchAll(
    comfy,
    Array.getSomes(
      Array.map(view.nodes, (node) =>
        Option.gen(function* () {
          const spec = yield* Record.get(specs, node.classType)
          const input = yield* Array.findFirst(
            spec.inputs,
            (slot) => NodeSpec.InputSpec.guards.Combo(slot.spec) && slot.spec.upload === "image"
          )
          const file = ComfySchema.fileRef(yield* textOf(node, input.name))
          return yield* isPicture(file) ? Option.some([node.id, file] as const) : Option.none()
        })
      )
    )
  )

/**
 * All the pictures there are for a drawing. Those `given` are each
 * `<node id>=<file>`, or `<file>` for one to show on the node that saved it.
 * One given for a node takes the place of what the workflow came with.
 */
export const gather = Effect.fnUntraced(function* <E, R>({
  comfy,
  given: texts,
  source,
  specs,
  view
}: {
  readonly source: Source
  readonly view: WorkflowView.WorkflowView
  readonly specs: Readonly<Record<string, NodeSpec.NodeSpec>>
  readonly given: ReadonlyArray<string>
  readonly comfy: Effect.Effect<Client, E, R>
}) {
  const path = yield* Path.Path
  const given = Array.map(texts, (text) => parse(view, text))
  const files = yield* ofFiles(view, given)
  const isGiven = Array.some(given, ({ file }) => path.resolve(file) === path.resolve(source.given))
  const own = yield* Option.match(source.picture, {
    onNone: () => Effect.succeed<Pictures>({}),
    onSome: (picture) => (isGiven ? Effect.succeed<Pictures>({}) : ofImage(view, source.given, picture))
  })
  const served = yield* Option.match(source.outputs, {
    onNone: () => Effect.succeed<Pictures>({}),
    onSome: (outputs) =>
      Effect.flatMap(comfy, (client) =>
        Effect.map(
          Effect.all([ofInputs(client, view, specs), ofOutputs(client, view, outputs)], { concurrency: 2 }),
          ([inputs, made]): Pictures => ({ ...inputs, ...made })
        )
      )
  })
  return { ...own, ...served, ...files } satisfies Pictures
})
