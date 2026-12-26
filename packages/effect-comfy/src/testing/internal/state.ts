/** What the fake ComfyUI holds: its queue, its history, its sockets, its files, and what it was sent. */
import { Array, Context, Effect, HashSet, type Latch, Option, Record, Ref, SubscriptionRef } from "effect"
import { type Socket } from "effect/socket"
import type * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"
import type * as AssetRoutes from "./assetRoutes.ts"
import * as AssetStore from "./assetStore.ts"
import type * as Python from "./python.ts"
import { type Options, type Post } from "./fake.ts"
import { imageBytes, modelFolders, outputImage, savedWorkflows, serverFeatures } from "./fixtures.ts"
import { inputFolder, outputFolder, pathOf, refPath } from "./folders.ts"
import { type Played } from "./outcome.ts"
import { type Scenario } from "./scenarios.ts"

export interface Job {
  /** ComfyUI's, which orders the queue: a float, which a client may choose. */
  readonly number: number
  readonly promptId: string
  readonly clientId: string | undefined
  readonly prompt: unknown
  /**
   * The scenarios the prompt's nodes pick, which say what a `Default` prompt
   * does. A prompt that `onPrompt` gave another outcome picks none.
   */
  readonly scenarios: HashSet.HashSet<Scenario>
  /** What `onPrompt` said the prompt does as it runs, unless that was `Default`. */
  readonly played: Option.Option<Played>
  /** What ComfyUI adds to the data of each of the prompt's messages. */
  readonly workflow: Readonly<Record<string, unknown>>
  /** What ComfyUI keeps with the prompt, made by `promptExtraData`. */
  readonly extraData: Readonly<Record<string, unknown>>
  /** The output nodes ComfyUI runs: none when the fake queued a prompt that has none. */
  readonly outputsToExecute: ReadonlyArray<string>
  /** The output nodes it does not run, since they failed its check. */
  readonly failedOutputs: ReadonlyArray<string>
  readonly createTime: number
}

export interface HistoryRecord {
  readonly job: Job
  readonly outputs: Record<string, unknown>
  readonly status: {
    readonly status_str: string
    readonly completed: boolean
    readonly messages: ReadonlyArray<readonly [string, unknown]>
  }
  readonly meta: Record<string, unknown>
}

export type History = ReadonlyArray<readonly [promptId: string, entry: HistoryRecord]>

/**
 * The queue and the history in one value, so a prompt moves from one to the
 * next in one step, as in ComfyUI, and is never in neither.
 */
export interface Prompts {
  readonly running: ReadonlyArray<Job>
  /** ComfyUI's heap of pending prompts. */
  readonly pending: Python.Heap<Job>
  /** In the order prompts first finished, as ComfyUI's dict keeps it. */
  readonly history: History
  /** Whether the test called `release`. */
  readonly released: boolean
  /**
   * Whether ComfyUI was asked to interrupt the running prompt since it
   * started: its `interrupt_processing` flag, which it clears as a prompt
   * starts.
   */
  readonly interrupted: boolean
  /**
   * ComfyUI's `last_node_id`: the node the running prompt started last, when
   * the prompt has a client id. It is cleared as the prompt ends, however it
   * ends.
   */
  readonly lastNode: Option.Option<string>
}

// Python's `<` on two queue items, `(number, prompt_id, prompt, ...)`: by
// number, then by id. Of two items with the same number and id, Python goes
// on to compare the prompts, dicts, which have no order, and raises: in
// `post_prompt`, which fails, or in the worker's thread, which stops for
// good. The fake puts neither first.
const runsBefore = (a: Job, b: Job): boolean => (a.number === b.number ? a.promptId < b.promptId : a.number < b.number)

/** As a Python dict does, an id already in the history keeps its place. */
export const addToHistory = (history: History, promptId: string, entry: HistoryRecord): History =>
  Array.some(history, ([id]) => id === promptId)
    ? Array.map(history, (kept) => (kept[0] === promptId ? ([promptId, entry] as const) : kept))
    : Array.append(history, [promptId, entry] as const)

export const remainingIn = ({ pending, running }: Prompts) => running.length + pending.items.length

export const queueItem = (job: Job) => [job.number, job.promptId, job.prompt, job.extraData, job.outputsToExecute]

interface Client {
  readonly clientId: string
  readonly writer: Socket.Writer
  /** Opens once the initial `status` and reconnect `executing` frames have been written. */
  readonly greeted: Latch.Latch
  /** Whether ComfyUI sends to it: not once a later socket took its client id. */
  readonly current: boolean
}

/** A write to ComfyUI's output, as `app/logger.py` keeps it: its time and text. */
export interface LogWrite {
  readonly t: string
  readonly m: string
}

export interface State {
  /** The worker, and a running `Busy` prompt, watch it. */
  readonly prompts: SubscriptionRef.SubscriptionRef<Prompts>
  /** Every open WebSocket, in the order they connected. */
  readonly sockets: SubscriptionRef.SubscriptionRef<ReadonlyArray<Client>>
  /** ComfyUI's count, which numbers the prompts sent without a `number`. */
  readonly counter: Ref.Ref<number>
  /** The files in ComfyUI's input, output and temp folders, by path (`/ComfyUI/input/a.png`). */
  readonly images: Ref.Ref<Readonly<Record<string, Uint8Array>>>
  /** The folders ComfyUI made in the user's, by path in it, which stay when the files in them go. */
  readonly folders: Ref.Ref<HashSet.HashSet<string>>
  /** Each prompt that succeeded, as JSON, whose outputs ComfyUI would have cached. */
  readonly succeeded: Ref.Ref<HashSet.HashSet<string>>
  /** Whether `POST /free` asked for an empty cache, which the next prompt starts with. */
  readonly freed: Ref.Ref<boolean>
  /** The paths of the files uploads wrote, in the order first written. */
  readonly uploaded: Ref.Ref<ReadonlyArray<string>>
  /** The workflow of each prompt queued, in order. */
  readonly queued: Ref.Ref<ReadonlyArray<ApiWorkflow.ApiWorkflow>>
  /** ComfyUI's log: its last `logCapacity` writes, oldest first. */
  readonly logs: Ref.Ref<ReadonlyArray<LogWrite>>
  /** The client ids subscribed to the log, in the order they subscribed. */
  readonly logSubscribers: SubscriptionRef.SubscriptionRef<ReadonlyArray<string>>
  /** Every JSON body POSTed, in order. */
  readonly posts: Ref.Ref<ReadonlyArray<Post>>
  /** The first text message of each WebSocket client, in order. */
  readonly hellos: SubscriptionRef.SubscriptionRef<ReadonlyArray<string>>
  /** The class of every `GET /object_info/{class}`, in order. */
  readonly classRequests: Ref.Ref<ReadonlyArray<string>>
  /** The user's data files, by path in the user's folder. */
  readonly files: Ref.Ref<Readonly<Record<string, unknown>>>
  /** The `comfy-user` header of each user data request. */
  readonly users: Ref.Ref<ReadonlyArray<string>>
  /** The raw multipart body of each upload, in order. */
  readonly uploadBodies: Ref.Ref<ReadonlyArray<string>>
  /** Whether ComfyUI has read its terminal's size, which a `logs` message sends only when it changes. */
  readonly terminalSized: Ref.Ref<boolean>
  /** ComfyUI's asset database, and what the Assets API's routes need of the rest. */
  readonly assets: AssetRoutes.FakeAssets["Service"]
  readonly options: Options
}

export class FakeState extends Context.Service<FakeState, State>()("effect-comfy/testing/FakeComfy/FakeState") {}

/** The feature flags ComfyUI answers. */
export const features = Effect.map(
  FakeState,
  ({ assets, options }) => options.features ?? { ...serverFeatures, assets: assets.enabled }
)

const assetsEnabled = (options: Options): boolean =>
  options.assets ?? Option.contains(Record.get(options.features ?? serverFeatures, "assets"), true)

/** The state of a fake that answers as `options` say, as it starts. */
export const makeState = Effect.fnUntraced(function* (options: Options) {
  const images = yield* Ref.make<Readonly<Record<string, Uint8Array>>>({
    [pathOf([...outputFolder, outputImage.filename])]: imageBytes,
    ...(options.files === undefined
      ? {
          // The images the samples' `LoadImage` offers.
          [pathOf([...inputFolder, "cat.png"])]: imageBytes,
          [pathOf([...inputFolder, "dog.png"])]: imageBytes
        }
      : Record.fromEntries(
          Array.getSomes(
            Array.map(options.files, (stored) =>
              Option.map(refPath(stored.file), (path) => [path, stored.bytes] as const)
            )
          )
        ))
  })
  const uploaded = yield* Ref.make<ReadonlyArray<string>>([])
  const posts = yield* Ref.make<ReadonlyArray<Post>>([])
  const uploadBodies = yield* Ref.make<ReadonlyArray<string>>([])
  const state: State = {
    prompts: yield* SubscriptionRef.make<Prompts>({
      running: [],
      pending: { items: [], lessThan: runsBefore },
      history: [],
      released: false,
      interrupted: false,
      lastNode: Option.none()
    }),
    sockets: yield* SubscriptionRef.make<ReadonlyArray<Client>>([]),
    counter: yield* Ref.make(0),
    images,
    folders: yield* Ref.make(HashSet.empty<string>()),
    succeeded: yield* Ref.make(HashSet.empty<string>()),
    freed: yield* Ref.make(false),
    uploaded,
    queued: yield* Ref.make<ReadonlyArray<ApiWorkflow.ApiWorkflow>>([]),
    logs: yield* Ref.make<ReadonlyArray<LogWrite>>([]),
    logSubscribers: yield* SubscriptionRef.make<ReadonlyArray<string>>([]),
    posts,
    hellos: yield* SubscriptionRef.make<ReadonlyArray<string>>([]),
    classRequests: yield* Ref.make<ReadonlyArray<string>>([]),
    files: yield* Ref.make(Record.mapKeys(savedWorkflows, (path) => `workflows/${path}`)),
    users: yield* Ref.make<ReadonlyArray<string>>([]),
    uploadBodies,
    terminalSized: yield* Ref.make(false),
    assets: {
      enabled: assetsEnabled(options),
      hashing: options.assetHashing === true,
      modelFolders: Record.keys(options.models ?? modelFolders),
      store: yield* Ref.make(AssetStore.empty),
      files: images,
      uploaded,
      posts,
      uploadBodies
    },
    options
  }
  return state
})
