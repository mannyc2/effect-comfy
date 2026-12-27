/**
 * What goes on a card (`comfy draw --card`): the pictures that a workflow made,
 * and what made them, read from what ComfyUI ran.
 */
import { Array, Console, Effect, Equal, FileSystem, Option, Path, Record, Result, Schema, String } from "effect"
import { type ComfyClient, ComfySchema } from "effect-comfy"
import { WorkflowView } from "effect-comfy/draw"
import {
  type ApiWorkflow,
  EditorWorkflow,
  type NodeSpec,
  PngMetadata,
  Recipe,
  Workflow,
  WorkflowProblem
} from "effect-comfy/workflow"
import * as Pictures from "./drawPictures.ts"
import { remedy, type Source } from "./drawSource.ts"
import { about, safe, safeLines, Unusable } from "./unusable.ts"

type Client = ComfyClient.ComfyClient["Service"]

/** What can be left off a card. */
export const Part = Schema.Literals(["prompt", "models", "loras", "settings", "seed", "workflow"])
export type Part = typeof Part.Type

/** A picture for the card, the name of its file, and as far as these are known, what ran to make it and the node that gave it. */
interface Made {
  readonly picture: WorkflowView.Picture
  readonly name: string
  readonly ran: Option.Option<ApiWorkflow.ApiWorkflow>
  readonly node: Option.Option<string>
}

// The nodes of what ran that a node of the drawing is: itself, or for one that is a subgraph those
// inside it that give a picture. Where the drawing was laid out anew, `57:9` is `57_9` in it.
const nodesOf = (
  ran: ApiWorkflow.ApiWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  id: string,
  name: string
): ReadonlyArray<string> => {
  const own = Array.filter([id, String.replaceAll(id, "_", ":")], (each) => Record.has(ran, each))
  if (Array.isReadonlyArrayNonEmpty(own)) {
    return Array.take(own, 1)
  }
  const inside = Record.filter(ran, (_, each) => String.startsWith(each, `${id}:`))
  const makers = Array.filter(Recipe.makersOf(ran, specs, name), (each) => Record.has(inside, each))
  return Array.isReadonlyArrayNonEmpty(makers) ? makers : Record.keys(inside)
}

// The most pictures of a card.
const most = 4

const ofFile = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, text: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { file, node } = Pictures.parse(view, text)
  const bytes = yield* about(file)(fs.readFile(file))
  return yield* Option.match(WorkflowView.picture(bytes), {
    onNone: () => new Unusable({ given: file, reason: "This is not a PNG, JPEG, GIF, WebP or AVIF picture" }),
    onSome: (picture) =>
      Effect.map(Effect.option(PngMetadata.workflow(bytes)), (ran): Made => ({
        picture,
        name: path.basename(file),
        ran,
        node
      }))
  })
})

// The pictures that a job saved, or else those it only showed.
const ofJob = Effect.fnUntraced(function* (comfy: Client, source: Source, outputs: ComfySchema.Outputs) {
  const all = Array.flatMap(Record.keys(outputs), (node) =>
    Array.map(
      Array.filter(ComfySchema.imagesOf(outputs, { nodeId: node }), (file) => Pictures.isPicture(file)),
      (file) => ({ node, file })
    )
  )
  const saved = Array.filter(all, ({ file }) => file.type === "output")
  const chosen = Array.take(Array.isReadonlyArrayNonEmpty(saved) ? saved : all, most)
  const fetched = yield* Effect.forEach(
    chosen,
    ({ file, node }) =>
      Effect.map(Pictures.fetched(comfy, file), (found) =>
        Option.map(found, (picture): Made => ({
          picture,
          name: file.filename,
          ran: source.ran,
          node: Option.some(node)
        }))
      ),
    { concurrency: 4 }
  )
  return Array.getSomes(fetched)
})

const madeOf = Effect.fnUntraced(function* <E, R>(
  source: Source,
  view: WorkflowView.WorkflowView,
  given: ReadonlyArray<string>,
  comfy: Effect.Effect<Client, E, R>
) {
  if (Array.isReadonlyArrayNonEmpty(given)) {
    return yield* Effect.forEach(Array.take(given, most), (text) => ofFile(view, text))
  }
  if (Option.isSome(source.picture)) {
    const path = yield* Path.Path
    return [
      { picture: source.picture.value, name: path.basename(source.given), ran: source.ran, node: Option.none() }
    ] satisfies ReadonlyArray<Made>
  }
  return Option.isSome(source.outputs) ? yield* ofJob(yield* comfy, source, source.outputs.value) : []
})

const without = (recipe: Recipe.Recipe, hidden: ReadonlyArray<Part>): Recipe.Recipe => {
  const isHidden = (part: Part) => Array.contains(hidden, part)
  // Some nodes take a LoRA from the prompt.
  const prompt = isHidden("loras")
    ? String.trim(String.replaceAll(recipe.prompt ?? "", /<(?:lora|lyco)[^>]*>/giu, ""))
    : recipe.prompt
  return {
    prompt: isHidden("prompt") || prompt === "" ? undefined : prompt,
    models: isHidden("models") ? [] : recipe.models,
    loras: isHidden("loras") ? [] : recipe.loras,
    passes: isHidden("settings") ? [] : recipe.passes,
    seed: isHidden("seed") ? undefined : recipe.seed
  }
}

/** How many words like `2 LoRAs` there are, or `the LoRA`. */
const counted = (count: number, one: string): string => `${count === 1 ? "the" : count} ${one}${count === 1 ? "" : "s"}`

// Said each time, since what a card tells of a workflow is not always meant to be told.
const describe = Effect.fnUntraced(function* (recipe: Recipe.Recipe, isRun: boolean, embed: boolean) {
  const told = [
    ...(recipe.prompt === undefined ? [] : ["the prompt"]),
    ...(recipe.models.length > 0 ? [counted(recipe.models.length, "model")] : []),
    ...(recipe.loras.length > 0 ? [counted(recipe.loras.length, "LoRA")] : []),
    ...(recipe.passes.length > 0 ? ["the settings"] : []),
    ...(recipe.seed === undefined ? [] : ["the seed"])
  ]
  if (Array.isReadonlyArrayNonEmpty(told)) {
    const last = Array.lastNonEmpty(told)
    const list = told.length === 1 ? last : `${Array.join(Array.dropRight(told, 1), ", ")} and ${last}`
    yield* Console.error(
      `The card shows ${list}.${embed ? "" : " --hide leaves out any of these."}${
        isRun
          ? ""
          : " They are what the workflow says, which may not be what made the picture, so the seed is left out."
      }`
    )
  }
  if (embed) {
    yield* Console.error("The file has the whole workflow in it too, with its prompts, notes and file names.")
  }
})

// What the workflow would run now, for a picture that does not say what made it.
const wouldRun = Effect.fnUntraced(function* (
  workflow: Workflow.Workflow,
  editor: EditorWorkflow.EditorWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
) {
  if (!Workflow.isEditor(workflow)) {
    return Option.some(workflow)
  }
  const graph = yield* Effect.result(EditorWorkflow.toApi(editor, specs))
  if (Result.isSuccess(graph)) {
    return Option.some(graph.success)
  }
  const missing = Array.dedupe(
    Array.flatMap(graph.failure.problems, (problem) =>
      WorkflowProblem.WorkflowProblem.guards.UnknownNodeClass(problem) ? [safe(problem.classType)] : []
    )
  )
  yield* Console.error(
    `The card cannot say what made the picture${
      Array.isReadonlyArrayNonEmpty(missing)
        ? `, for lack of the definition of ${Array.join(missing, ", ")}. ${remedy}`
        : `. ${safeLines(graph.failure.message)}`
    }`
  )
  return Option.none<ApiWorkflow.ApiWorkflow>()
})

// Whether this workflow can be the one that ran: all that ran is in it. In the editor's format, what
// is in a subgraph has the id of the subgraph's node first.
const isOf = (ran: ApiWorkflow.ApiWorkflow, workflow: Workflow.Workflow): boolean => {
  const types = Workflow.isEditor(workflow)
    ? new Map(Array.map(workflow.nodes, ({ id, type }) => [`${id}`, type] as const))
    : new Map(Array.map(Record.toEntries(workflow), ([id, node]) => [id, node.class_type] as const))
  return Array.every(Record.toEntries(ran), ([id, { class_type: classType }]) => {
    const outer = types.get(String.replace(id, /:.*$/su, ""))
    return types.get(id) === classType || (String.includes(id, ":") && outer !== undefined)
  })
}

/** What the card shows, in the words of `Card.frame`. */
export const gather = Effect.fnUntraced(function* <E, R>({
  comfy,
  editor,
  embed,
  given,
  hidden,
  source,
  specs,
  view
}: {
  readonly source: Source
  readonly editor: EditorWorkflow.EditorWorkflow
  readonly view: WorkflowView.WorkflowView
  readonly specs: Readonly<Record<string, NodeSpec.NodeSpec>>
  readonly given: ReadonlyArray<string>
  readonly hidden: ReadonlyArray<Part>
  /** Whether the file has the workflow in it. */
  readonly embed: boolean
  readonly comfy: Effect.Effect<Client, E, R>
}) {
  const made = yield* madeOf(source, view, given, comfy)
  if (!Array.isReadonlyArrayNonEmpty(made)) {
    return yield* new Unusable({
      given: source.given,
      reason:
        "There is no picture for the card. Give one with --picture, or draw a PNG that ComfyUI saved, or job:<id> for one that ComfyUI ran"
    })
  }
  const isRun = Array.every(made, ({ ran }) => Option.isSome(ran))
  // One that is given without what made it may be of the job or the image that the workflow is from.
  const now = isRun || Option.isSome(source.ran) ? source.ran : yield* wouldRun(source.workflow, editor, specs)
  const recipes = yield* Effect.forEach(made, ({ name, node, ran }) => {
    const graph = Option.getOrElse(
      Option.orElse(ran, () => now),
      (): ApiWorkflow.ApiWorkflow => ({})
    )
    const nodes = Option.match(node, {
      onNone: () => Recipe.makersOf(graph, specs, name),
      onSome: (id) => nodesOf(graph, specs, id, name)
    })
    // A mistake in the command, as it is without a card. A job can have pictures of nodes that are not in
    // its workflow: a loop's copy of one has an id of its own.
    return Array.isReadonlyArrayNonEmpty(given) &&
      Option.isSome(node) &&
      !Array.isReadonlyArrayNonEmpty(nodes) &&
      Option.isNone(WorkflowView.nodeFor(view, node.value))
      ? new Unusable({ given: name, reason: `The workflow has no node ${safe(node.value)} that this could be of` })
      : Effect.succeed(Recipe.make(graph, specs, nodes))
  })
  const [first, ...others] = recipes
  const whole = Array.reduce(others, first ?? Recipe.empty, (all, each) => Recipe.common(all, each))
  const recipe = without(whole, isRun ? hidden : [...hidden, "seed"])
  if (isRun && Equal.equals(whole, Recipe.empty)) {
    yield* Console.error("The card does not say what made the picture, for the workflow that ran does not tell.")
  }
  yield* describe(recipe, isRun, embed)
  const isOther = Array.some(made, ({ ran }) => Option.exists(ran, (graph) => !isOf(graph, source.workflow)))
  if (isOther) {
    yield* Console.error(
      `The card has no sketch of ${safe(source.given)}, which is not the workflow that made the picture.`
    )
  }
  return {
    pictures: Array.map(made, ({ picture }) => picture),
    recipe,
    sketch:
      !isOther &&
      !Array.contains(hidden, "workflow") &&
      // A sketch of fewer says nothing.
      Array.countBy(view.nodes, (node) => !WorkflowView.isNote(node)) >= 5
  }
})
