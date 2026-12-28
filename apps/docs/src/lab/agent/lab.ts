/**
 * An agent that calls a workflow as a tool. What it says and wants is written by
 * hand. The MCP server, how the agent hears of the run, and the answer with the
 * picture in it are the library's, with a pretend ComfyUI behind them.
 */
import {
  Array,
  Cause,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Queue,
  Record,
  Ref,
  Schema,
  Stream,
  String
} from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { TemplateTools } from "effect-comfy/mcp"
import { FakeComfy } from "effect-comfy/testing"
import { ApiWorkflow } from "effect-comfy/workflow"
import { McpProtocol, McpTest } from "effect/ai"
import { Base64 } from "effect/encoding"
import { paint } from "../../../samples/tool.ts"
import type { DidNotLoad } from "../../app/chunk.ts"
import { pictureOf } from "../../program/pictures.ts"
import * as Net from "../Network.ts"
import { Seen } from "./Seen.ts"
import { type Param, type WishId, wishOf } from "./wishes.ts"

const host = "127.0.0.1:8188"
/** No one has measured these. */
const pace = { loads: Duration.millis(420), step: Duration.millis(55), saves: Duration.millis(160) }

export interface Ask {
  readonly wish: WishId
  /** What the tool lets an agent set. */
  readonly picked: ReadonlyArray<Param>
}
export interface Lab {
  /** One question, and all that comes of it. */
  readonly run: (ask: Ask) => Stream.Stream<Seen>
}

/** The site's picture of something, in the shape that was asked for. */
export const fileOf = (text: string, width: number, height: number): string =>
  `/pictures/shapes/${pictureOf(text).name}-${width > height ? "wide" : width < height ? "tall" : "square"}.webp`

const readNodes = Schema.decodeUnknownEffect(ApiWorkflow.ApiWorkflow)
const nodeOf = (nodes: ApiWorkflow.ApiWorkflow, type: string) =>
  Array.head(ApiWorkflow.findNodes(nodes, { classType: type }))
const idOf = (nodes: ApiWorkflow.ApiWorkflow, type: string): string =>
  Option.match(nodeOf(nodes, type), { onNone: () => "", onSome: ([id]) => id })
const isWhole = Schema.is(Schema.Int)
const isText = Schema.is(Schema.String)

/** What a workflow that ComfyUI was sent makes. */
export const madeBy = (nodes: ApiWorkflow.ApiWorkflow) => {
  const valueOf = (type: string, input: string): Option.Option<unknown> =>
    Option.flatMap(nodeOf(nodes, type), ([, { inputs }]) => Record.get(inputs, input))
  const whole = (type: string, input: string, otherwise: number): number =>
    Option.getOrElse(
      Option.filter(valueOf(type, input), (each) => isWhole(each)),
      () => otherwise
    )
  const text = valueOf("KSampler", "positive").pipe(
    Option.flatMap((link) => ApiWorkflow.followLink(nodes, link)),
    Option.flatMap(({ node }) => Record.get(node.inputs, "text")),
    Option.filter((each) => isText(each)),
    Option.getOrElse(() => "")
  )
  return {
    text,
    width: whole("EmptyLatentImage", "width", 1024),
    height: whole("EmptyLatentImage", "height", 1024),
    steps: whole("KSampler", "steps", 1)
  }
}
export type Made = ReturnType<typeof madeBy>

const readEvent = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.toCodecJson(ComfySchema.RunEvent)))

/** What a progress notification says, as far as the figure shows it. */
const heardIn = (message: string): Option.Option<Seen> =>
  Option.flatMap(readEvent(message), (event) =>
    ComfySchema.RunEvent.guards.Executing(event) && event.nodeId !== null
      ? Option.some(Seen.cases.Worked.make({ node: event.nodeId }))
      : ComfySchema.RunEvent.guards.Progress(event)
        ? Option.some(Seen.cases.Stepped.make({ step: event.value, of: event.max }))
        : Option.none()
  )
/** What went wrong, without where. */
const problemOf = (cause: Cause.Cause<unknown>): string =>
  String.takeLeft(
    Array.join(
      Array.map(Cause.prettyErrors(cause), ({ message }) => message),
      " "
    ),
    200
  )

const Progress = Schema.Struct({ message: Schema.String })
const readProgress = Schema.decodeUnknownOption(Progress)

export const make = (bytes: (file: string) => Effect.Effect<Uint8Array, DidNotLoad>) =>
  Effect.gen(function* () {
    /** Which picture it is only comes out once ComfyUI has the prompt. If it doesn't load, that ends the call. */
    const lacking = yield* Deferred.make<never, DidNotLoad>()
    const made = yield* Ref.make(Option.none<Made>())
    const server = FakeComfy.layerWith({
      onPrompt: ({ workflow }) =>
        Effect.gen(function* () {
          const nodes = yield* Effect.orDie(readNodes(workflow))
          const picture = madeBy(nodes)
          yield* Ref.set(made, Option.some(picture))
          const file = { filename: "paint_00001_.png", subfolder: "", type: "output" } as const
          const whole = yield* bytes(fileOf(picture.text, picture.width, picture.height)).pipe(
            Effect.catch((error) => Effect.andThen(Deferred.fail(lacking, error), Effect.never))
          )
          return FakeComfy.Outcome.cases.Succeed.make({
            takes: { [idOf(nodes, "CheckpointLoaderSimple")]: pace.loads, [idOf(nodes, "VAEDecode")]: pace.saves },
            progress: {
              [idOf(nodes, "KSampler")]: Array.makeBy(picture.steps, (index) => ({
                value: index + 1,
                max: picture.steps,
                takes: pace.step
              }))
            },
            outputs: { [idOf(nodes, "SaveImage")]: { images: [file] } },
            files: [{ file, bytes: whole }]
          })
        })
    }).pipe(Layer.provide(Net.layerServer(8188)))
    const comfy = yield* Layer.build(
      ComfyClient.layer({ baseUrl: new URL(`http://${host}`) }).pipe(
        Layer.merge(server),
        Layer.provideMerge(Net.layer({ latency: 12 }))
      )
    ).pipe(
      // The page has built some of the same layers for itself, over the real network.
      Effect.provideService(Layer.CurrentMemoMap, Layer.makeMemoMapUnsafe())
    )

    /** The agent: it reads what the tool takes, and sends what it has of that. */
    const agent = Effect.fnUntraced(function* ({ picked, wish }: Ask, tell: (seen: Seen) => void) {
      const { params } = paint.settings
      const tools = TemplateTools.layer([
        {
          ...paint,
          settings: { ...paint.settings, params: Record.filter(params, (_, name) => Array.contains(picked, name)) }
        }
      ])
      const client = yield* McpTest.makeClient(tools.pipe(Layer.provide(Layer.succeedContext(comfy))), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const { tools: offered } = yield* client.listTools()
      const tool = yield* Effect.fromOption(Array.head(offered))
      const takes = tool.inputSchema["properties"]
      const sent = Record.filter(wishOf(wish).wants, (_, name) => Predicate.hasProperty(takes, name))
      tell(Seen.cases.Called.make({ tool: tool.name, sent }))
      yield* Queue.take(client.notifications).pipe(
        Effect.map(({ payload }) =>
          Option.match(
            Option.flatMap(readProgress(payload), ({ message }) => heardIn(message)),
            {
              onNone: () => undefined,
              onSome: (seen) => tell(seen)
            }
          )
        ),
        Effect.forever,
        Effect.forkScoped({ startImmediately: true })
      )
      const { content } = yield* client.callTool({
        name: tool.name,
        arguments: sent,
        _meta: { progressToken: "paint" }
      })
      const image = yield* Effect.fromOption(
        Array.findFirst(content, (block) => (block.type === "image" ? Option.some(block) : Option.none()))
      )
      const { height, width } = Option.getOrElse(yield* Ref.get(made), () => ({ width: 1024, height: 1024 }))
      tell(
        Seen.cases.Answered.make({
          picture: { href: `data:${image.mimeType};base64,${Base64.encode(image.data)}`, width, height }
        })
      )
    })

    return {
      run: (ask) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const seen = yield* Queue.unbounded<Seen, Cause.Done>()
            yield* agent(ask, (each) => void Queue.offerUnsafe(seen, each)).pipe(
              Effect.raceFirst(Deferred.await(lacking)),
              Effect.catchCause((cause) =>
                Effect.sync(() => void Queue.offerUnsafe(seen, Seen.cases.Failed.make({ text: problemOf(cause) })))
              ),
              Effect.ensuring(Queue.end(seen)),
              Effect.scoped,
              Effect.forkScoped
            )
            return Stream.fromQueue(seen)
          })
        )
    } satisfies Lab
  })
