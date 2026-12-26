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
import {
  Array,
  Context,
  Duration,
  Effect,
  Exit,
  Formatter,
  Layer,
  Option,
  Predicate,
  Record,
  Redacted,
  Result,
  Schedule,
  Schema,
  type Scope,
  Stream
} from "effect"
import { ComfyClient, ifRunning, layerFromConnection } from "../ComfyClient.ts"
import { ComfyConnection, InvalidOption } from "../ComfyConnection.ts"
import {
  ComfyRequestError,
  isTransient,
  PromptNotFound,
  PromptValidationError,
  type RunFailed,
  type RunInterrupted
} from "../ComfyError.ts"
import {
  type NodeOutput,
  type Outputs as Reported,
  outputsOf,
  type PromptId,
  randomPromptId,
  RunEvent
} from "../ComfySchema.ts"
import {
  type Call,
  type Called,
  CallTypeId,
  isOutput,
  type NoSuchOutput,
  type Output,
  type Outputs,
  OutputTypeId
} from "../graph/Graph.ts"
import { byNameAndPosition } from "../internal/nodeOutputs.ts"
import { secureRandom } from "../internal/random.ts"
import * as NodeSpec from "../workflow/NodeSpec.ts"
import { assemble, type Assembled, slotName, Source, type Target, valueName } from "./internal/assemble.ts"
import * as Bridge from "./internal/bridge.ts"
import { isPlain, readPlain } from "./internal/plain.ts"
import type { Collected } from "./internal/wire.ts"
import {
  type BridgeMismatch,
  type BridgeMissing,
  NotAnOutputNode,
  type NotAPicture,
  PromptIdUsed,
  type SessionEnded,
  UnexpectedValue,
  ValueNotHeld
} from "./SessionError.ts"
import type { ValueInfo } from "./ValueInfo.ts"

// -----------------------------------------------------------------------------
// Held values
// -----------------------------------------------------------------------------

/**
 * @since 0.0.7
 * @category type ids
 */
export const HeldTypeId: unique symbol = Symbol.for("effect-comfy/NodeSession/Held")

/**
 * @since 0.0.7
 * @category type ids
 */
export type HeldTypeId = typeof HeldTypeId

/**
 * A value of ComfyUI type `T` that ComfyUI holds for a session. It is an
 * output of the node that gave it, so any input of its type takes it: in the
 * session as the value, and in `Graph.compile` as that node.
 *
 * @since 0.0.7
 * @category models
 */
export interface Held<out T extends string = string> extends Output<T> {
  readonly [HeldTypeId]: {
    /** The session that holds it: a name of its own, which opens nothing. */
    readonly session: string
    /** What the add-on has it under. */
    readonly name: string
  }
}

/**
 * Whether a value is a reference to one that ComfyUI holds.
 *
 * @since 0.0.7
 * @category guards
 */
export const isHeld = (value: unknown): value is Held<never> =>
  isOutput(value) && Predicate.hasProperty(value, HeldTypeId)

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

type Mode = "held" | "plain"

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

const isRequestError = Schema.is(ComfyRequestError)
const isPromptNotFound = Schema.is(PromptNotFound)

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

// Something a step is asked for, and the node it is from.
interface Asked {
  readonly origin: Call | string
  readonly target: Target
  /** The one output asked for, or none for a node. */
  readonly only: Option.Option<number>
}

// A step that ran.
interface Done {
  readonly promptId: PromptId
  readonly asked: ReadonlyArray<Asked>
  readonly collected: Collected
  /** What each node asked for reported. */
  readonly reports: ReadonlyArray<NodeOutput>
}

// What a step runs its nodes for: what they give, or what they report.
type Purpose = "hold" | "report"

const isCalled = (value: unknown): value is Called => Predicate.hasProperty(value, CallTypeId)
const isAskable = (value: unknown): value is Askable => isCalled(value) || isOutput(value)

const refused = (reason: ValueNotHeld["reason"]): Source => Source.Refused({ error: new ValueNotHeld({ reason }) })

// None for a node that `unchecked` made, whose class says nothing.
const outputsOfCall = (call: Call | string): Outputs => (Predicate.isString(call) ? [] : (call.outputs ?? []))
const slotsOf = (call: Call): ReadonlyArray<number> => Array.map(outputsOfCall(call), (_, slot) => slot)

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

  const id = yield* random.uuidV4()
  // The values ComfyUI holds, by the names the add-on has them under.
  const live = new Set<string>()
  const forget = (names: ReadonlyArray<string>): void => {
    for (const name of names) {
      live.delete(name)
    }
  }
  // What the nodes that were run gave, by slot: only what was asked for.
  const given = new WeakMap<Call, ReadonlyMap<number, string>>()
  // The classes that ComfyUI runs a node of though nothing reads it.
  const outputNodes = new Set<string>()

  const heldOf = (origin: Call | string, slot: number, name: string): Held<never> => ({
    [OutputTypeId]: { node: origin, slot },
    [HeldTypeId]: { session: id, name }
  })
  const heldSource = (name: string): Source => (live.has(name) ? Source.Held({ value: name }) : refused("Released"))
  const nameOf = (held: Held): Result.Result<string, ValueNotHeld> => {
    const { name, session } = held[HeldTypeId]
    if (session !== id) {
      return Result.fail(new ValueNotHeld({ reason: "OtherSession" }))
    }
    return live.has(name) ? Result.succeed(name) : Result.fail(new ValueNotHeld({ reason: "Released" }))
  }

  // Where an output that a node reads comes from. A node that was run, and is
  // not asked for again in this step, is not run again: not for an output that
  // was not asked for then, either.
  const sourceIn =
    (asked: ReadonlySet<Call>) =>
    (output: Output): Source => {
      if (isHeld(output)) {
        return Result.match(nameOf(output), {
          onFailure: (error) => Source.Refused({ error }),
          onSuccess: (value) => Source.Held({ value })
        })
      }
      const { node, slot } = output[OutputTypeId]
      if (Predicate.isString(node)) {
        return refused("OtherWorkflow")
      }
      const names = asked.has(node) ? undefined : given.get(node)
      if (names === undefined) {
        return Source.Run({ call: node })
      }
      const name = names.get(slot)
      return name === undefined ? refused("NotAsked") : heldSource(name)
    }

  const askedOf = (nodes: ReadonlyArray<Askable | Called>, purpose: Purpose) => {
    const calls = new Set<Call>(
      Array.flatMap(nodes, (node): ReadonlyArray<Call> => {
        if (isCalled(node)) {
          return [node[CallTypeId]]
        }
        const { node: origin } = node[OutputTypeId]
        return isHeld(node) || Predicate.isString(origin) ? [] : [origin]
      })
    )
    const sourceOf = sourceIn(calls)
    const asked = Array.map(nodes, (node): Asked => {
      if (isCalled(node)) {
        const call = node[CallTypeId]
        return {
          origin: call,
          // One output is held to report a node that has any, since ComfyUI runs
          // a node only to save something or for another node to read.
          target: {
            source: Source.Run({ call }),
            slots: purpose === "hold" ? slotsOf(call) : Array.take(slotsOf(call), 1)
          },
          only: Option.none()
        }
      }
      const { node: origin, slot } = node[OutputTypeId]
      return { origin, target: { source: sourceOf(node), slots: [slot] }, only: Option.some(slot) }
    })
    return { asked, sourceOf }
  }

  // A step that failed or was interrupted leaves nothing in ComfyUI, and is
  // turned away if its prompt is still on the way. In the background, as
  // ComfyUI may not answer now, and only until the session ends.
  const giveUp = (step: string) => Effect.forkIn(Effect.ignore(routes.release({ steps: [step] })), scope)

  // How a prompt ComfyUI already has ended. It is in neither the queue nor
  // the history for as long as ComfyUI is still checking it.
  const follow = (promptId: PromptId) =>
    Effect.retry(
      Effect.suspend(() => outputsOf(comfy("WatchPrompt", { promptId }))),
      {
        while: (error) => isPromptNotFound(error),
        schedule: Schedule.max([Schedule.spaced("250 millis"), Schedule.during(connection.unreachableAfter)])
      }
    )

  // Queues a step and waits for its end, for what its nodes report. Only the
  // ComfyUI that the session was opened in has its values.
  const queue = (assembled: Assembled, step: PromptId): Effect.Effect<Reported, StepError> => {
    const events = ifRunning(
      comfy("Run", {
        workflow: assembled.workflow,
        outputs: assembled.outputs,
        promptId: step,
        extraData: { ...options.extraData, effect_comfy: { key: Redacted.value(key), step } }
      })
    )
    // ComfyUI queues the nodes that passed its check without the others. As
    // this stops following the prompt, the client cancels it.
    const whole = Stream.tap(events, (event) =>
      RunEvent.guards.Queued(event) && event.nodeErrors !== undefined && !Record.isEmptyReadonlyRecord(event.nodeErrors)
        ? Effect.fail(
            new PromptValidationError({
              message: "Prompt outputs failed validation",
              errorType: "prompt_outputs_failed_validation",
              nodeErrors: event.nodeErrors
            })
          )
        : Effect.void
    )
    return outputsOf(whole).pipe(
      Effect.catchTags({
        // The add-on turns a step away that got in before, and ComfyUI then
        // says that there is no prompt. A ComfyUI that restarted without the
        // add-on does not know its nodes.
        PromptValidationError: (error) =>
          Effect.flatMap(routes.collect(step), (found): Effect.Effect<Reported, StepError> => {
            if (error.errorType !== "no_prompt" || !found.arrived) {
              return Effect.fail(error)
            }
            return found.closed ? Effect.fail(new PromptIdUsed({ promptId: step })) : follow(step)
          }),
        PromptNotFound: (error) =>
          // Its end was cleared from the history, if it had one.
          Effect.flatMap(routes.collect(step), (found) => (found.finished ? Effect.succeed({}) : Effect.fail(error))),
        // The add-on's own nodes fail when the session is over, which
        // `collect` then says, or when a value was released meanwhile.
        RunFailed: (error) =>
          error.nodeId !== undefined && assembled.isOurs(error.nodeId)
            ? Effect.andThen(
                routes.collect(step),
                Effect.fail(error.classType === "EffectComfyValue" ? new ValueNotHeld({ reason: "Released" }) : error)
              )
            : Effect.fail(error)
      })
    )
  }

  const specOf = (classType: string) =>
    Effect.map(comfy("GetObjectInfo", { nodeClass: classType }), (info) =>
      Option.map(Record.get(info, classType), (definition) => NodeSpec.fromDefinition(classType, definition))
    )

  // The class that ComfyUI runs for a node of `classType`: of one it does not
  // have, its first replacement, as `POST /api/prompt` puts that in its place.
  const specOrReplacement = Effect.fnUntraced(function* (classType: string) {
    const spec = yield* specOf(classType)
    if (Option.isSome(spec)) {
      return spec
    }
    const replacements = yield* comfy("GetNodeReplacements")
    return yield* Option.match(
      Option.flatMap(Record.get(replacements, classType), (all) => Array.head(all)),
      { onNone: () => Effect.succeedNone, onSome: ({ newClass }) => specOf(newClass) }
    )
  })

  // Whether ComfyUI runs a node of a class though nothing reads it. Any other it
  // leaves out without a word, and so it can one whose definition fails, where it
  // refuses a class that it neither has nor replaces. `GetObjectInfo` gives nothing
  // for either, so both are refused here.
  const runsAlone = Effect.fnUntraced(function* (
    classType: string,
    nodeId: string
  ): Effect.fn.Return<boolean, ComfyRequestError | PromptValidationError> {
    if (outputNodes.has(classType)) {
      return true
    }
    const spec = yield* ifRunning(specOrReplacement(classType))
    if (Option.isNone(spec)) {
      return yield* new PromptValidationError({
        message: `This ComfyUI does not have ${classType}. Install the custom node that provides it. If it is installed, ComfyUI's log says why it does not work.`,
        errorType: "missing_node_type",
        extraInfo: { nodeId, classType },
        nodeErrors: {}
      })
    }
    const { outputNode } = spec.value
    if (outputNode) {
      outputNodes.add(classType)
    }
    return outputNode
  })

  // Remembers what a step gave, for the steps that read it.
  const remember = ({ asked, collected, promptId }: Done, purpose: Purpose): void => {
    for (const [index, { origin, target }] of asked.entries()) {
      // A report holds nothing, and leaves what an earlier step holds of the node.
      const slots = purpose === "hold" ? target.slots : []
      const names = Array.map(slots, (slot) => [slot, valueName(promptId, index, slot)] as const)
      for (const [slot, name] of names) {
        if (Record.has(collected.values, slotName(index, slot))) {
          live.add(name)
        }
      }
      if (!Predicate.isString(origin) && Source.$is("Run")(target.source)) {
        given.set(origin, new Map([...(given.get(origin) ?? []), ...names]))
      }
    }
  }

  const runStep = Effect.fnUntraced(function* (
    nodes: ReadonlyArray<Askable | Called>,
    purpose: Purpose,
    promptId: PromptId | undefined
  ): Effect.fn.Return<Done, StepError> {
    const step = promptId ?? (yield* randomPromptId)
    const { asked, sourceOf } = askedOf(nodes, purpose)
    const targets = Array.map(asked, ({ target }) => target)
    const assembled = yield* Effect.fromResult(assemble(step, targets, sourceOf))
    for (const [{ slots, source }, nodeId] of Array.zip(targets, assembled.ids)) {
      if (slots.length === 0 && Source.$is("Run")(source) && !(yield* runsAlone(source.call.classType, nodeId))) {
        return yield* new NotAnOutputNode({ classType: source.call.classType })
      }
    }
    return yield* Effect.gen(function* () {
      const reported = yield* queue(assembled, step)
      const collected = yield* routes.collect(step)
      if (collected.closed || !collected.finished) {
        return yield* new PromptIdUsed({ promptId: step })
      }
      const reports = Array.map(assembled.ids, (node) => Option.getOrElse(Record.get(reported, node), () => ({})))
      const done: Done = { promptId: step, asked, collected, reports }
      remember(done, purpose)
      return done
    }).pipe(
      Effect.onExit((exit) => {
        // The caller can ask again for a step that ComfyUI may still run.
        const waits =
          promptId !== undefined &&
          Option.exists(Exit.findErrorOption(exit), (error) => isRequestError(error) && isTransient(error))
        return Exit.isSuccess(exit) || waits ? Effect.void : giveUp(step)
      })
    )
  })

  const valueAt = (
    mode: Mode,
    { asked, collected, promptId }: Done,
    index: number,
    slot: number
  ): Result.Result<unknown, UnexpectedValue> => {
    const origin = Option.match(Array.get(asked, index), { onNone: () => "", onSome: (each) => each.origin })
    const output = Array.get(outputsOfCall(origin), slot)
    if (mode === "held" || !Option.exists(output, ([, type]) => isPlain(type))) {
      return Result.succeed(heldOf(origin, slot, valueName(promptId, index, slot)))
    }
    const [name, type] = Option.getOrElse(output, () => ["", ""] as const)
    return Result.mapError(
      readPlain(type, Record.get(collected.values, slotName(index, slot))),
      (found) => new UnexpectedValue({ promptId, output: name, expected: type, found })
    )
  }
  const resultAt = (mode: Mode, done: Done, index: number, asked: Asked): Result.Result<unknown, UnexpectedValue> => {
    const outputs = outputsOfCall(asked.origin)
    const only = outputs.length === 1 ? Option.some(0) : asked.only
    return Option.match(only, {
      onSome: (slot) => valueAt(mode, done, index, slot),
      onNone: () =>
        Result.map(Result.all(Array.map(outputs, (_, slot) => valueAt(mode, done, index, slot))), (values) =>
          byNameAndPosition(outputs, (slot) => Option.getOrUndefined(Array.get(values, slot)))
        )
    })
  }
  const askAll = Effect.fnUntraced(function* (
    mode: Mode,
    nodes: ReadonlyArray<Askable>,
    promptId: PromptId | undefined
  ): Effect.fn.Return<ReadonlyArray<unknown>, StepError | UnexpectedValue> {
    const done = yield* runStep(nodes, "hold", promptId)
    return yield* Effect.fromResult(
      Result.all(Array.map(done.asked, (asked, index) => resultAt(mode, done, index, asked)))
    )
  })
  const ask =
    (mode: Mode) =>
    (
      nodes: Askable | Readonly<Record<string, Askable>>,
      stepOptions?: StepOptions
    ): Effect.Effect<unknown, StepError | UnexpectedValue> =>
      isAskable(nodes)
        ? Effect.map(askAll(mode, [nodes], stepOptions?.promptId), ([result]) => result)
        : Effect.map(askAll(mode, Record.values(nodes), stepOptions?.promptId), (results) =>
            Record.fromEntries(Array.zip(Record.keys(nodes), results))
          )

  const report = Effect.fnUntraced(function* (
    nodes: Readonly<Record<string, Called>>,
    stepOptions?: StepOptions
  ): Effect.fn.Return<Readonly<Record<string, NodeOutput>>, StepError> {
    const { collected, promptId, reports } = yield* runStep(Record.values(nodes), "report", stepOptions?.promptId)
    const names = Array.map(Record.keys(collected.values), (name) => `${promptId}.${name}`)
    yield* Effect.forkIn(Effect.ignore(routes.release({ values: names })), scope)
    return Record.fromEntries(Array.zip(Record.keys(nodes), reports))
  })

  const give = Effect.fnUntraced(function* <T extends "IMAGE" | "MASK">(
    type: T,
    file: Uint8Array,
    giveOptions?: { readonly name?: string | undefined }
  ): Effect.fn.Return<Held<T>, AskError | NotAPicture> {
    const name = yield* random.uuidV4()
    yield* routes.givePicture(name, type, file)
    live.add(name)
    const image = giveOptions?.name ?? `${name}.png`
    return heldOf(type === "IMAGE" ? loadImage(image) : loadImageMask(image), 0, name)
  })

  const release = Effect.fnUntraced(function* (
    ...held: ReadonlyArray<Held>
  ): Effect.fn.Return<void, AskError | ValueNotHeld> {
    const names = Array.map(held, (value) => value[HeldTypeId].name)
    if (Array.some(held, (value) => value[HeldTypeId].session !== id)) {
      return yield* new ValueNotHeld({ reason: "OtherSession" })
    }
    return yield* Effect.map(routes.release({ values: names }), () => forget(names))
  })

  return NodeSession.of({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `resultAt` gives what Results says for each node, which TypeScript cannot follow through a mapped tuple
    run: ask("plain") as NodeSession["Service"]["run"],
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as for `run`, and a held value is never unexpected
    hold: ask("held") as NodeSession["Service"]["hold"],
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a report for each node given, by its name
    report: report as NodeSession["Service"]["report"],
    inspect: (held) => Effect.flatMap(Effect.fromResult(nameOf(held)), (name) => routes.describe(name)),
    pictures: (held) =>
      Stream.paginate(0, (index) =>
        Effect.map(
          Effect.flatMap(Effect.fromResult(nameOf(held)), (name) => routes.readPicture(name, index)),
          ({ count, png }) => [[png], index + 1 < count ? Option.some(index + 1) : Option.none()] as const
        )
      ),
    give,
    release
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
