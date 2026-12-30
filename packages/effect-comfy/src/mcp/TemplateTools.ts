/**
 * Exposes workflow templates as MCP tools: one tool per template, whose input
 * is the template's parameters, so an agent calls `portrait({ prompt })`
 * instead of sending a workflow to `RunTemplate`.
 *
 * - Each template is described through `DescribeTemplate` when the layer is
 *   built, so the tools check values with the server's own node definitions,
 *   and a template that does not fit the server fails the layer with
 *   `TemplateInvalid`.
 * - A template whose settings declare `params` takes those names as its
 *   inputs; one without takes every settable input, by its `title.input`
 *   name where that means one input alone and by its address otherwise.
 * - The tool calls an input by its name, or, where Claude's API would refuse
 *   that (`Load Checkpoint.ckpt_name` has a space), by one made of it,
 *   `Load_Checkpoint.ckpt_name`, with the name as its description if none is
 *   declared.
 * - An input is optional when it has a value (in the workflow or as a
 *   declared default) or ComfyUI does not require it; its description is the
 *   declared one. An optional input left out or sent as `null` keeps its
 *   value.
 * - An input with a choice list shows the choices the server listed, and
 *   takes another value of their type too: the files it lists (models,
 *   images) change while the tool is served, so the run checks the value,
 *   against a list it reads again once ComfyUI restarts. An upload-capable
 *   input (`LoadImage.image`, etc.) also takes `{ filename, bytes }` (with
 *   base64-encoded bytes), uploading the file through `RunTemplate.uploads`.
 * - Seeds the call leaves out are drawn anew, as ComfyUI's editor does after
 *   each run, so calling a tool twice gives two images.
 * - The tool runs the template to the end, sends each event as an MCP
 *   progress notification (when the caller asked for progress), and returns
 *   `{ count, last }` in `structuredContent`, with `nodeErrors` when ComfyUI
 *   left out output nodes, which says why. Unless `includeImages` is set to
 *   `false`, up to four saved output images from a `Succeeded` run are also
 *   fetched and attached as MCP image content blocks so the agent sees them
 *   directly. A text after them names each picture of the run that is not
 *   attached, and why: it is a preview, one too many, over 8 MiB, not a PNG,
 *   JPEG, GIF or WebP, or could not be fetched. A declared error becomes an
 *   `isError` tool result carrying the encoded error, which calls an input
 *   what the tool calls it.
 *
 * Tool names follow `RpcMcp.toolName`. An empty name, a name over 64
 * characters, two templates with one name, or a name in `reserved` fail the
 * layer with a `DefinitionError`.
 *
 * @since 0.0.0
 */
import { Array, Effect, Layer, Option, Order, Record, Ref, Result, Schema, Stream } from "effect"
import { McpSchema, McpServer, Prompt as AiPrompt, Tool, Toolkit } from "effect/ai"
import type { Headers } from "effect/http"
import { Rpc, RpcClient } from "effect/rpc"
import { ComfyClient } from "../ComfyClient.ts"
import type * as ComfyError from "../ComfyError.ts"
import * as ComfyRpcs from "../ComfyRpcs.ts"
import * as ComfySchema from "../ComfySchema.ts"
import { DefinitionError, withStreamHeaders } from "../internal/erasedRpc.ts"
import { linkValueSchema } from "../internal/linkValues.ts"
import { listed } from "../internal/listed.ts"
import { oneOf } from "../internal/oneOf.ts"
import type * as EditorWorkflow from "../workflow/EditorWorkflow.ts"
import * as NodeSpec from "../workflow/NodeSpec.ts"
import * as Template from "../workflow/Template.ts"
import {
  callHeaders,
  inputNames,
  isInputName,
  parametersOf,
  pictureType,
  streamSummary,
  summarize,
  toolName,
  toolNameProblems
} from "./internal/mcpTools.ts"

/**
 * A template to expose, and the name of its tool. `extraData` goes along with
 * each run, as `RunTemplate` takes it: `{ extra_pnginfo: {} }` keeps the workflow
 * out of the files that ComfyUI saves.
 *
 * @since 0.0.0
 * @category models
 */
export interface TemplateTool {
  readonly name: string
  readonly source: ComfySchema.TemplateSource
  readonly settings?: Template.Settings | undefined
  /** @since 0.0.7 */
  readonly extraData?: Readonly<Record<string, unknown>> | undefined
}

/**
 * Why describing a template failed while the layer was built.
 *
 * @since 0.0.0
 * @category errors
 */
export type DescribeError =
  | ComfyError.PromptValidationError
  | Template.TemplateInvalid
  | EditorWorkflow.ConversionFailed
  | ComfyError.WorkflowNotFound
  | ComfyError.ComfyRequestError

const Failure = Rpc.exitSchema(ComfyRpcs.RunTemplate).error
const Success = Schema.Struct({
  ...streamSummary(ComfySchema.RunEvent).fields,
  nodeErrors: Schema.optionalKey(ComfySchema.NodeErrors)
})
const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(ComfySchema.RunEvent)))
const encodeSummary = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(Success)))

const MAX_TOOL_IMAGES = 4

interface Unseen {
  readonly file: string
  readonly why: string
}

const isUpload = Schema.is(ComfySchema.Upload)

const uploadValue = ComfySchema.Upload.annotate({
  description: "A file to upload for this input (filename and base64-encoded bytes)."
})

// `RunTemplate` names an input as the template does, which the agent may know by another name.
const asToolNames = (error: Template.TemplateInvalid, names: Readonly<Record<string, string>>) => {
  const nameOf = (name: string) => Option.getOrElse(Record.get(names, name), () => name)
  return new Template.TemplateInvalid({
    problems: Array.map(error.problems, (problem) =>
      "name" in problem && problem.name !== undefined ? { ...problem, name: nameOf(problem.name) } : problem
    )
  })
}

const makeRunHandler = (
  comfy: ComfyClient["Service"],
  server: McpServer.McpServer["Service"],
  headers: Effect.Effect<Headers.Input>,
  { names, template }: { readonly template: TemplateTool; readonly names: Readonly<Record<string, string>> },
  includeImages: boolean
) =>
  Effect.fnUntraced(function* (
    args: Readonly<Record<string, unknown>>,
    context: { readonly modelOutput: (parts: ReadonlyArray<AiPrompt.ToolModelOutputPart>) => Effect.Effect<void> }
  ) {
    const sent = yield* headers
    // An optional input's schema takes null, as MCP clients send for
    // an argument they leave out, and decodes it as undefined, which
    // a template would read as a value.
    const defined = Record.filter(args, (value) => value !== undefined)
    const [uploads, params] = Record.partition(defined, (value) =>
      isUpload(value) ? Result.succeed(value) : Result.fail(value)
    )
    // Which output nodes ComfyUI left out only `Queued` says, and the agent gets the last event.
    const nodeErrors = yield* Ref.make<ComfySchema.NodeErrors | undefined>(undefined)
    const stream = withStreamHeaders(
      comfy("RunTemplate", {
        source: template.source,
        settings: template.settings,
        params,
        uploads,
        randomizeSeeds: true,
        extraData: template.extraData
      }),
      sent
    ).pipe(
      Stream.tap((event) =>
        ComfySchema.RunEvent.guards.Queued(event) ? Ref.set(nodeErrors, event.nodeErrors) : Effect.void
      ),
      Stream.catchTag("TemplateInvalid", (error) => Stream.fail(asToolNames(error, names)))
    )
    const run = yield* summarize(server, stream, (event) => encodeEvent(event))
    const leftOut = yield* Ref.get(nodeErrors)
    const summary: typeof Success.Type = leftOut === undefined ? run : { ...run, nodeErrors: leftOut }
    if (includeImages) {
      const [attached, unseen] = Array.separate(yield* fetchPictures(comfy, summary, sent))
      const text = yield* Effect.orDie(encodeSummary(summary))
      yield* context.modelOutput([
        AiPrompt.makePart("text", { text }),
        ...attached,
        // An agent that is not told says that it saw them, or runs the workflow again.
        ...Array.map(Record.toEntries(Array.groupBy(unseen, ({ why }) => why)), ([why, pictures]) => {
          const files = Array.map(pictures, ({ file }) => file)
          return AiPrompt.makePart("text", { text: `${listed(files, "and")} not attached: ${why}` })
        })
      ])
    }
    return summary
  })

// The pictures of a run, each as the agent gets it or with why it does not.
const fetchPictures = Effect.fnUntraced(function* (
  comfy: ComfyClient["Service"],
  summary: typeof Success.Type,
  sent: Headers.Input
): Effect.fn.Return<ReadonlyArray<Result.Result<AiPrompt.FilePart, Unseen>>> {
  if (summary.last === undefined || !ComfySchema.RunEvent.guards.Succeeded(summary.last)) {
    return []
  }
  return yield* Effect.forEach(
    // The saved ones first, as only they are counted.
    Array.sortWith(ComfySchema.imagesOf(summary.last.outputs), ({ type }) => type !== "output", Order.Boolean),
    (ref, index) =>
      (ref.type !== "output"
        ? Effect.fail("only saved pictures are")
        : index < MAX_TOOL_IMAGES
          ? Effect.mapError(RpcClient.withHeaders(comfy("GetImage", ref), sent), ({ message }) => message)
          : Effect.fail(`only the first ${MAX_TOOL_IMAGES} are`)
      ).pipe(
        Effect.flatMap((data) =>
          Effect.map(Effect.fromResult(pictureType(data)), (mediaType) =>
            AiPrompt.makePart("file", { data, mediaType, fileName: ref.filename })
          )
        ),
        // As a file input takes it, so the agent can hand it to another tool.
        Effect.mapError((why) => ({ file: ComfySchema.filePath(ref), why })),
        Effect.result
      ),
    { concurrency: 4 }
  )
})

type Value = Schema.Codec<unknown, unknown>

/**
 * The schema of one input of a template's tool.
 *
 * @since 0.0.0
 * @category tools
 */
export type Field = Value | Schema.optional<Value>

// The types that a choice list's values have. One without any lists files, which are texts.
const choiceType = (choices: ReadonlyArray<NodeSpec.Choice>): Value =>
  Array.match(
    Array.filter(NodeSpec.Choice.members, (type) => Array.some(choices, (choice) => Schema.is(type)(choice))),
    { onEmpty: () => Schema.String, onNonEmpty: (types) => Schema.Union(types) }
  )

// A single widened choice: the choices the server listed when the layer was
// built (omitted when the server listed none, since `Schema.Literals([])` emits
// `not: {}`), plus any other value of their type.
const singleChoice = (options: ReadonlyArray<NodeSpec.Choice>): Value => {
  const fallback = choiceType(options)
  return Array.isReadonlyArrayNonEmpty(options) ? Schema.Union([oneOf(options), fallback]) : fallback
}

// The value an input takes. A choice list is the server's when the layer is
// built, and the files it lists (models, the images in ComfyUI's input
// folder) change while the tool is served, so the tool takes any value of the
// choices' type, showing the choices it was told of, and leaves the check to
// the run, which reads the list again once ComfyUI restarts. A `multiselect`
// choice list also takes an array of choices.
//
// A list for a link is asked for as the list alone, without the `__value__` it
// goes to ComfyUI in.
const valueOf = (spec: NodeSpec.InputSpec): Option.Option<Value> => {
  if (NodeSpec.InputSpec.guards.Link(spec)) {
    return linkValueSchema(NodeSpec.typeOf(spec))
  }
  if (!NodeSpec.InputSpec.guards.Combo(spec)) {
    return NodeSpec.valueSchema(spec)
  }
  const single = singleChoice(spec.options)
  const base = spec.multiselect === true ? Schema.Union([single, Schema.Array(single)]) : single
  return Option.some(spec.upload === undefined ? base : Schema.Union([base, uploadValue]))
}

// The schema of one input, optional when it can be left out. The description is
// the whole input's, `null` included: a client shows the one at the top.
const fieldOf = (parameter: Template.Parameter, description: string | undefined): Option.Option<Field> =>
  Option.map(valueOf(parameter.spec), (schema) => {
    const annotations = description === undefined ? {} : { description }
    return parameter.required && parameter.value === undefined
      ? schema.annotate(annotations)
      : Schema.optionalKey(Schema.UndefinedOr(schema).annotate(annotations))
  })

/**
 * The input fields of a template's tool, by the names `RunTemplate` takes: the
 * declared ones when its settings declare any, otherwise every settable input's.
 *
 * **Example** (The fields of a template, with and without declared names)
 *
 * ```ts import.meta.vitest
 * import { Effect, Record, Schema } from "effect"
 * import { TemplateTools } from "effect-comfy/mcp"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const declared = Effect.runSync(
 *   Template.make(Samples.txt2img, specs, { params: { prompt: { input: "Positive.text" } } })
 * )
 * const undeclared = Effect.runSync(Template.make(Samples.txt2img, specs))
 *
 * Record.keys(TemplateTools.fields(Template.describe(declared))) // => ["prompt"]
 * Record.has(TemplateTools.fields(Template.describe(undeclared)), "KSampler.steps") // => true
 * ```
 *
 * @since 0.0.0
 * @category tools
 */
export const fields = (description: Template.Description): Record<string, Field> => {
  const declared = Record.keys(description.settings?.params ?? {})
  const named = Array.isReadonlyArrayNonEmpty(declared)
    ? Array.getSomes(
        Array.map(declared, (name) =>
          Option.map(
            Array.findFirst(description.parameters, (parameter) => Array.contains(parameter.names, name)),
            (parameter) => [name, parameter] as const
          )
        )
      )
    : Array.map(description.parameters, (parameter) => [parameter.names[0] ?? parameter.address, parameter] as const)
  return Record.fromEntries(
    Array.getSomes(
      Array.map(named, ([name, parameter]) => {
        const described = parameter.description ?? (isInputName(name) ? undefined : name)
        return Option.map(fieldOf(parameter, described), (field) => [name, field] as const)
      })
    )
  )
}

// A template's source as a caller would write it, to say which template a
// problem is about.
const describeSource = (source: ComfySchema.TemplateSource): string =>
  ComfySchema.TemplateSource.match(source, {
    Saved: ({ path }) => `saved:${path}`,
    Gallery: ({ module, name }) => (module === undefined ? `gallery:${name}` : `gallery:${module}/${name}`),
    Inline: () => "given inline"
  })

const toolDescription = (name: string, description: Template.Description) =>
  description.description ??
  `Runs the ComfyUI workflow "${name}" and returns its last event, with the output images when it succeeds.`

/**
 * Registers one MCP tool per template, calling `DescribeTemplate` and
 * `RunTemplate` through the `ComfyClient`. Merge the layer into an
 * `McpServer`'s registrations.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = <RH = never>(
  templates: ReadonlyArray<TemplateTool>,
  options?: {
    /** Names of the server's other tools, which a template may not take. */
    readonly reserved?: ReadonlyArray<string> | undefined
    /**
     * Headers sent with every call, the `DescribeTemplate` calls that build
     * the layer included. By default, the `authorization` header of the MCP
     * request, when it came over HTTP. A `ComfyHost` or `MultiHost` reads its
     * token from the `ComfyClient`'s connection: give it to that client's
     * layer, and it stands for every call in place of the agent's.
     */
    readonly headers?: Effect.Effect<Headers.Input, never, RH> | undefined
    /**
     * Whether to fetch saved output images and attach them as MCP image content
     * blocks alongside the summary. Defaults to `true`.
     *
     * @since 0.0.3
     */
    readonly includeImages?: boolean | undefined
  }
): Layer.Layer<never, DefinitionError | DescribeError, McpServer.McpServer | ComfyClient | RH> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const problems = toolNameProblems([
        ...Array.map(options?.reserved ?? [], (name) => ({ name, ifEmpty: "a reserved tool name is empty" })),
        ...Array.map(templates, ({ name, source }) => ({
          name,
          ifEmpty: `the template ${describeSource(source)} has an empty name, and its tool is named after it`
        }))
      ])
      if (Array.isReadonlyArrayNonEmpty(problems)) {
        return yield* new DefinitionError({ problems })
      }
      if (!Array.isReadonlyArrayNonEmpty(templates)) {
        return Layer.empty
      }
      const comfy = yield* ComfyClient
      const server = yield* McpServer.McpServer
      const headers = yield* callHeaders(options?.headers)
      const includeImages = options?.includeImages ?? true
      // Describing a template is a call too: RPC middleware that checks a
      // token on each call refuses it without the headers.
      const describing = yield* headers
      const described = yield* Effect.forEach(
        templates,
        (template) =>
          Effect.map(
            RpcClient.withHeaders(
              comfy("DescribeTemplate", { source: template.source, settings: template.settings }),
              describing
            ),
            (description) => ({ template, description, inputs: fields(description) })
          ),
        { concurrency: 4 }
      )
      const tools = Array.map(described, ({ description, inputs, template }) =>
        Tool.make(toolName(template.name), {
          description: toolDescription(template.name, description),
          parameters: parametersOf(inputs),
          success: Success,
          failure: Failure,
          // The whole error, as `RpcMcp` sends it, not only its message.
          failureMode: "return",
          dependencies: [McpSchema.McpRequestContext]
        })
          .annotate(Tool.Readonly, false)
          .annotate(Tool.Destructive, false)
          // Refuses a misspelled input by its name, rather than run with the value the workflow has.
          .annotate(Tool.Strict, true)
      )
      const handlers = Record.fromEntries(
        Array.map(
          described,
          ({ inputs, template }) =>
            [
              toolName(template.name),
              makeRunHandler(
                comfy,
                server,
                headers,
                { template, names: inputNames(Record.keys(inputs)) },
                includeImages
              )
            ] as const
        )
      )
      const toolkit = Toolkit.make(...tools)
      return McpServer.toolkit(toolkit).pipe(Layer.provide(toolkit.toLayer(handlers)))
    })
  )
