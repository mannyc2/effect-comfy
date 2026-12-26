/**
 * Runs the nodes of a ComfyUI one call at a time, from a program that looks
 * at each result and decides what to run next.
 *
 * ```ts
 * const program = Effect.gen(function* () {
 *   const session = yield* NodeSession.NodeSession
 *   const [model, clip, vae] = yield* session.run(CheckpointLoaderSimple({ ckpt_name: "sdxl.safetensors" }))
 *   // Every later step uses the model that is loaded.
 *   const size = yield* session.run(GetImageSize({ image }))
 *   const latent = yield* session.run(EmptyLatentImage({ width: size.width * 2, height: size.height * 2 }))
 * })
 * ```
 *
 * The nodes are the classes `comfy codegen` writes, called as for
 * `Graph.compile`. ComfyUI runs them, through its own queue, so a step waits
 * its turn behind other prompts. Numbers and texts come back as they are. A
 * model, a latent or a picture stays in ComfyUI, and the program gets a
 * reference to it, a `Held`, which any input of its type takes.
 *
 * **It needs the `effect-comfy-bridge` add-on in ComfyUI.** Without it, or with
 * one too old, a session fails to open with an error that says so.
 *
 * **A node runs once for each `run` it is in**, also when ComfyUI's cache
 * could have answered, and when the connection drops as the step is queued.
 * What a session has run is not run again to be read: give a node's result to
 * the next one, or the node itself, and the value held is used. Asking for a
 * node holds all its outputs, and asking for one output holds that one: reading
 * another then fails with `ValueNotHeld`. A node that was only a part of a
 * step, and not asked for, runs again in each step that reads it.
 *
 * **Values are held** until they are released, or the session's scope closes,
 * because the program ended, failed or was interrupted. A program that is
 * killed releases nothing, so ComfyUI does it when it has not heard from the
 * session for its `lease`.
 *
 * **One ComfyUI has the values**, so a session needs a `ComfyConnection` to
 * it, and does not run through a `ComfyHost` or a pool: a pool sends each
 * prompt to the server that suits it, and a host shares one connection
 * between callers who must not reach each other's values. That is a type
 * error, since neither provides a `ComfyConnection`. For one of a pool's
 * servers, give `ComfyConnection.layer` that server's address.
 *
 * **What was found becomes a workflow** with `Graph.compile`, which takes
 * nodes that read held values: it adds the nodes those came from, with the
 * inputs they had, so what comes out is an ordinary workflow, for a ComfyUI
 * without the add-on too.
 *
 * @since 0.0.7
 */
import { Array, Context, Duration, Effect, Formatter, Layer, Option, Record, Result, type Scope, Stream } from "effect"
import { ComfyClient, layerFromConnection } from "../ComfyClient.ts"
import { ComfyConnection, InvalidOption } from "../ComfyConnection.ts"
import type {
  ComfyRequestError,
  PromptNotFound,
  PromptValidationError,
  RunFailed,
  RunInterrupted
} from "../ComfyError.ts"
import type { NodeOutput, PromptId } from "../ComfySchema.ts"
import { type Call, type Called, isOutput, type NoSuchOutput, type Output, type Outputs } from "../graph/Graph.ts"
import { hasClosed } from "../internal/hasClosed.ts"
import { secureRandom } from "../internal/random.ts"
import * as Bridge from "./internal/bridge.ts"
import { type Held, makeLedger } from "./internal/held.ts"
import { isCalled, type Mode, resultsOf } from "./internal/results.ts"
import { makeSteps } from "./internal/steps.ts"
import {
  type BridgeMismatch,
  type BridgeMissing,
  type NotAnOutputNode,
  type NotAPicture,
  type PromptIdUsed,
  SessionEnded,
  type UnexpectedValue,
  type ValueNotHeld
} from "./SessionError.ts"
import type { ValueInfo } from "./ValueInfo.ts"

// -----------------------------------------------------------------------------
// Held values
// -----------------------------------------------------------------------------

export {
  /**
   * @since 0.0.7
   * @category type ids
   */
  HeldTypeId,
  /**
   * A value of ComfyUI type `T` that ComfyUI holds for a session. It is an
   * output of the node that gave it, so any input of its type takes it: in the
   * session as the value, and in `Graph.compile` as that node.
   *
   * @since 0.0.7
   * @category models
   */
  type Held,
  /**
   * Whether a value is a reference to one that ComfyUI holds.
   *
   * @since 0.0.7
   * @category guards
   */
  isHeld
} from "./internal/held.ts"

// -----------------------------------------------------------------------------
// Results
// -----------------------------------------------------------------------------

/**
 * What a step can be asked for: a node made by calling its class, for all its
 * outputs, or one output of a node.
 *
 * @since 0.0.7
 * @category models
 */
export type Askable = Called<Outputs> | Output

// What each output of ComfyUI type `T` is to the program.
interface Plain {
  readonly INT: number
  readonly FLOAT: number
  readonly STRING: string
  readonly BOOLEAN: boolean
}
type HeldAs<T extends string> = [T] extends ["*"] ? Held<never> : Held<T>
type ValueOf<T extends string, M extends Mode> = [T] extends [never]
  ? Held<never>
  : M extends "held"
    ? HeldAs<T>
    : T extends keyof Plain
      ? Plain[T]
      : HeldAs<T>

// As `Graph.NodeOutputs` gives a node's outputs by position.
type Positions<O extends Outputs, M extends Mode> = number extends O["length"]
  ? unknown
  : O extends readonly []
    ? unknown
    : ReadonlyArray<NoSuchOutput> & {
        readonly [K in Exclude<keyof O & `${number}`, O[number][0]>]: O[K] extends readonly [
          string,
          infer T extends string
        ]
          ? ValueOf<T, M>
          : never
      }

type NodeResult<O extends Outputs, M extends Mode> = O extends readonly [readonly [string, infer T extends string]]
  ? ValueOf<T, M>
  : { readonly [E in O[number] as E[0]]: ValueOf<E[1], M> } & Positions<O, M>

type ResultOf<N, M extends Mode> =
  N extends Called<infer O extends Outputs> ? NodeResult<O, M> : N extends Output<infer T> ? ValueOf<T, M> : never

type ResultsOf<N, M extends Mode> = N extends Askable ? ResultOf<N, M> : { readonly [K in keyof N]: ResultOf<N[K], M> }

/**
 * What `run` gives for `N`.
 *
 * - For a node with one output, that output's value. For a node with several,
 *   each value by its output's name, and in order for destructuring.
 * - For one output, its value.
 * - For a record of these, a record of what each gives.
 *
 * An `INT` or `FLOAT` is a `number`, a `STRING` a `string` and a `BOOLEAN` a
 * `boolean`. Every other value is a `Held`.
 *
 * @since 0.0.7
 * @category models
 */
export type Results<N> = ResultsOf<N, "plain">

/**
 * What `hold` gives for `N`: as `Results`, with every value a `Held`.
 *
 * @since 0.0.7
 * @category models
 */
export type HeldResults<N> = ResultsOf<N, "held">

// -----------------------------------------------------------------------------
// The session
// -----------------------------------------------------------------------------

/**
 * @since 0.0.7
 * @category models
 */
export interface Options {
  /**
   * How long ComfyUI holds the session's values after it last heard from this
   * program. The session tells it every third of this that it is still there,
   * so it matters only when the program is killed or cut off. Defaults to 5
   * minutes; the add-on takes from 10 seconds to a day, and brings another
   * value to the nearer of the two.
   */
  readonly lease?: Duration.Input | undefined
  /**
   * What every step sends as ComfyUI's `extra_data`, such as
   * `api_key_comfy_org`, the key for nodes that are paid for.
   */
  readonly extraData?: Readonly<Record<string, unknown>> | undefined
}

/**
 * @since 0.0.7
 * @category models
 */
export interface StepOptions {
  /**
   * The step's prompt id, for a call that may be made again: a second call
   * with the same nodes and the same id gives what the first one ran, or
   * waits for it, and runs nothing. Without one, a step whose connection was
   * gone for longer than `unreachableAfter` may have run with nobody to ask
   * for its results. A step that was interrupted, or that ComfyUI refused, is
   * over: running it after all needs a new id. It is a lowercase UUID, which
   * `ComfySchema.randomPromptId` makes.
   */
  readonly promptId?: PromptId | undefined
}

/**
 * How a session's calls can fail for reasons that are not the step's: the
 * session is over, or ComfyUI could not be asked.
 *
 * @since 0.0.7
 * @category errors
 */
export type AskError = BridgeMissing | ComfyRequestError | SessionEnded

/**
 * How a step can fail. All but `UnexpectedValue`, whose values are held, leave
 * nothing of the step behind, and every failure leaves the values from earlier
 * steps as they were, but for `SessionEnded`.
 *
 * @since 0.0.7
 * @category errors
 */
export type StepError =
  | AskError
  | NotAnOutputNode
  | PromptIdUsed
  | PromptNotFound
  | PromptValidationError
  | RunFailed
  | RunInterrupted
  | ValueNotHeld

/**
 * A session with one ComfyUI. `layer` opens one for as long as the layer
 * lives, and `make` for as long as a scope does.
 *
 * @since 0.0.7
 * @category services
 */
export class NodeSession extends Context.Service<
  NodeSession,
  {
    /**
     * Runs one node, one output's node, or a record of them as one step, with
     * the nodes they read that this session does not hold. Gives numbers and
     * texts as they are and a `Held` for everything else (`Results`).
     *
     * ComfyUI checks the whole step before it runs any of it, but for a node
     * with no outputs, which it checks by itself. A step that fails gives
     * nothing, so run what must be kept, such as a paid node, as a step of its
     * own.
     *
     * Calling it again runs the nodes again, `Effect.retry` too, unless
     * `promptId` says it is the same call.
     */
    readonly run: <const N extends Askable | Readonly<Record<string, Askable>>>(
      nodes: N,
      options?: StepOptions
    ) => Effect.Effect<Results<N>, StepError | UnexpectedValue>
    /**
     * `run`, but for numbers and texts too it gives a `Held`: for an output
     * that gives a list of them, or a seed larger than a `number` holds.
     */
    readonly hold: <const N extends Askable | Readonly<Record<string, Askable>>>(
      nodes: N,
      options?: StepOptions
    ) => Effect.Effect<HeldResults<N>, StepError>
    /**
     * Runs nodes as one step for what they report rather than what they
     * output, such as the files `SaveImage` saved. Gives each node's report by
     * the name it was given under, which `ComfySchema.imagesOf` and `filesOf`
     * read the files of. A node that reports nothing gives `{}`. It holds no
     * output, so a node to be read as well belongs in `run`.
     */
    readonly report: <const N extends Readonly<Record<string, Called>>>(
      nodes: N,
      options?: StepOptions
    ) => Effect.Effect<{ readonly [K in keyof N]: NodeOutput }, StepError>
    /** Says what a held value is: its type and shape, and a tensor's range and whether it has NaN. */
    readonly inspect: (held: Held) => Effect.Effect<ValueInfo, AskError | ValueNotHeld>
    /**
     * The pictures of an `IMAGE` or a `MASK` as PNG files, one at a time: a
     * batch has several. A mask is gray, white where it is 1.
     */
    readonly pictures: (
      held: Held<"IMAGE" | "MASK">
    ) => Stream.Stream<Uint8Array, AskError | NotAPicture | ValueNotHeld>
    /**
     * Gives ComfyUI a picture to hold, from a PNG, JPEG or WebP file: as an
     * `IMAGE`, without its transparency, or as a `MASK`, which is how red the
     * picture is: in a gray one, 1 where it is white. It can have as many
     * pixels as one of 8192x8192. ComfyUI writes no file.
     *
     * To `Graph.compile` it is a `LoadImage`, or a `LoadImageMask`, of the
     * input file `name`, so upload the picture under that name before running
     * the workflow. Without one it gets a name of its own.
     */
    readonly give: <const T extends "IMAGE" | "MASK">(
      type: T,
      file: Uint8Array,
      options?: { readonly name?: string | undefined }
    ) => Effect.Effect<Held<T>, AskError | NotAPicture>
    /**
     * Lets go of values before the session ends. Releasing one twice does
     * nothing. A step that is waiting in ComfyUI's queue to read one fails.
     */
    readonly release: (...held: ReadonlyArray<Held>) => Effect.Effect<void, AskError | ValueNotHeld>
  }
>()("effect-comfy/session/NodeSession") {}

const defaultLease = Duration.minutes(5)

// How long the end of a session may take, so that a program over a ComfyUI
// that stopped answering still ends. The lease then does the rest.
const closeTimeout = Duration.seconds(10)

const leaseOf = (options: Options) =>
  Option.match(
    Option.filter(Duration.fromInput(options.lease ?? defaultLease), (lease) => Duration.isFinite(lease)),
    {
      onNone: () =>
        Effect.die(
          new InvalidOption({ option: "lease", value: Formatter.format(options.lease), expected: "a finite duration" })
        ),
      onSome: (lease) => Effect.succeed(Duration.toSeconds(lease))
    }
  )

const isAskable = (value: unknown): value is Askable => isCalled(value) || isOutput(value)

/**
 * Opens a session that lasts as long as the scope: when it closes, ComfyUI
 * lets go of everything the session held. `layer` makes it a service.
 *
 * @since 0.0.7
 * @category constructors
 */
export const make = Effect.fnUntraced(function* (
  options: Options = {}
): Effect.fn.Return<
  NodeSession["Service"],
  BridgeMismatch | BridgeMissing | ComfyRequestError,
  ComfyConnection | Scope.Scope
> {
  const connection = yield* ComfyConnection
  const scope = yield* Effect.scope
  const random = yield* secureRandom
  // A client of its own, over this connection: one from the program could go
  // through a host or a pool, to a ComfyUI that does not have the values.
  const comfy = Context.get(yield* Layer.build(Layer.fresh(layerFromConnection)), ComfyClient)
  const bridge = Bridge.make(connection)
  const seconds = yield* leaseOf(options)
  const { key, lease } = yield* Effect.acquireRelease(bridge.open(seconds), (opened) =>
    bridge
      .session(opened.key)
      .close.pipe(
        Effect.timeout(closeTimeout),
        Effect.ignore({ log: "Debug", message: "Could not close the ComfyUI session, which ends by itself" })
      )
  )
  const routes = bridge.session(key)
  yield* Effect.sleep(Duration.seconds(lease / 3)).pipe(
    Effect.andThen(Effect.catchTag(routes.renew, ["BridgeMissing", "ComfyRequestError"], () => Effect.void)),
    Effect.forever,
    // The next call says that the session is over.
    Effect.ignore,
    Effect.forkScoped
  )

  const isOver = yield* hasClosed
  /** Does `call`, unless the scope closed: a program can take the session out of it. */
  const whileOpen = <A, E>(call: Effect.Effect<A, E>): Effect.Effect<A, E | SessionEnded> =>
    Effect.suspend((): Effect.Effect<A, E | SessionEnded> => (isOver() ? Effect.fail(new SessionEnded({})) : call))

  const ledger = makeLedger(yield* random.uuidV4())
  const steps = yield* makeSteps({
    comfy,
    routes,
    ledger,
    key,
    extraData: options.extraData,
    unreachableAfter: connection.unreachableAfter
  })
  const runStep: typeof steps = (nodes, purpose, promptId) => whileOpen(steps(nodes, purpose, promptId))

  const askAll = (
    mode: Mode,
    nodes: ReadonlyArray<Askable>,
    promptId: PromptId | undefined
  ): Effect.Effect<ReadonlyArray<unknown>, StepError | UnexpectedValue> =>
    Effect.flatMap(runStep(nodes, "hold", promptId), (done) => Effect.fromResult(resultsOf(ledger, mode, done)))
  const ask =
    (mode: Mode) =>
    (
      nodes: Askable | Readonly<Record<string, Askable>>,
      { promptId }: StepOptions = {}
    ): Effect.Effect<unknown, StepError | UnexpectedValue> =>
      isAskable(nodes)
        ? Effect.map(askAll(mode, [nodes], promptId), ([result]) => result)
        : Effect.map(askAll(mode, Record.values(nodes), promptId), (results) =>
            Record.fromEntries(Array.zip(Record.keys(nodes), results))
          )

  const report = Effect.fnUntraced(function* (
    nodes: Readonly<Record<string, Called>>,
    stepOptions: StepOptions = {}
  ): Effect.fn.Return<Readonly<Record<string, NodeOutput>>, StepError> {
    const { collected, promptId, reports } = yield* runStep(Record.values(nodes), "report", stepOptions.promptId)
    const names = Array.map(Record.keys(collected.values), (name) => `${promptId}.${name}`)
    yield* Effect.forkIn(Effect.ignore(routes.release({ values: names })), scope)
    return Record.fromEntries(Array.zip(Record.keys(nodes), reports))
  })

  const give = Effect.fnUntraced(function* <T extends "IMAGE" | "MASK">(
    type: T,
    file: Uint8Array,
    giveOptions: { readonly name?: string | undefined } = {}
  ): Effect.fn.Return<Held<T>, AskError | NotAPicture> {
    const name = yield* random.uuidV4()
    yield* routes.givePicture(name, type, file)
    ledger.add(name)
    const image = giveOptions.name ?? `${name}.png`
    return ledger.reference(type === "IMAGE" ? loadImage(image) : loadImageMask(image), 0, name)
  })

  const release = Effect.fnUntraced(function* (
    held: ReadonlyArray<Held>
  ): Effect.fn.Return<void, AskError | ValueNotHeld> {
    const names = yield* Effect.fromResult(Result.all(Array.map(held, (value) => ledger.ownNameOf(value))))
    yield* routes.release({ values: names })
    ledger.forget(names)
  })

  const withName = <A, E>(
    held: Held,
    look: (name: string) => Effect.Effect<A, E>
  ): Effect.Effect<A, E | SessionEnded | ValueNotHeld> =>
    whileOpen(Effect.flatMap(Effect.fromResult(ledger.nameOf(held)), (name) => look(name)))

  return NodeSession.of({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `resultsOf` gives what Results says for each node, which TypeScript cannot follow through a mapped tuple
    run: ask("plain") as NodeSession["Service"]["run"],
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as for `run`, and a held value is never unexpected
    hold: ask("held") as NodeSession["Service"]["hold"],
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a report for each node given, by its name
    report: report as NodeSession["Service"]["report"],
    inspect: (held) => withName(held, (name) => routes.describe(name)),
    pictures: (held) =>
      Stream.paginate(0, (index) =>
        Effect.map(
          withName(held, (name) => routes.readPicture(name, index)),
          ({ count, png }) => [[png], index + 1 < count ? Option.some(index + 1) : Option.none()] as const
        )
      ),
    give: (type, file, giveOptions) => whileOpen(give(type, file, giveOptions)),
    release: (...held) => whileOpen(release(held))
  })
})

// What a picture that was given is to an ordinary workflow.
const loadImage = (image: string): Call => ({
  classType: "LoadImage",
  title: "Load Image",
  inputs: [["image", image]],
  outputs: [
    ["IMAGE", "IMAGE"],
    ["MASK", "MASK"]
  ]
})
const loadImageMask = (image: string): Call => ({
  classType: "LoadImageMask",
  title: "Load Image (as Mask)",
  // What the add-on reads of the file, too.
  inputs: [
    ["image", image],
    ["channel", "red"]
  ],
  outputs: [["MASK", "MASK"]]
})

/**
 * A session for as long as the layer lives, over the `ComfyConnection` it is
 * given, which `ComfyClient.layerFromConnection` can share. It fails to build
 * when ComfyUI does not answer, or has no add-on that fits.
 *
 * @since 0.0.7
 * @category layers
 */
export const layer = (
  options?: Options
): Layer.Layer<NodeSession, BridgeMismatch | BridgeMissing | ComfyRequestError, ComfyConnection> =>
  Layer.effect(NodeSession, make(options))
