/** What a test tells the fake ComfyUI, and what it sees of it. */
import { Context, type Effect, type Record, type Stream } from "effect"
import type * as ComfySchema from "../../ComfySchema.ts"
import type * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"
import type { gallery } from "./fixtures.ts"
import { type Outcome, type StoredFile } from "./outcome.ts"

/**
 * A prompt as `POST /prompt` sent it, for `Options.onPrompt` to look at.
 *
 * @since 0.0.4
 * @category models
 */
export interface Prompt {
  /** The id the request named, or the one ComfyUI made for it. */
  readonly promptId: ComfySchema.PromptId
  /** The workflow ComfyUI checks: with each class it renamed replaced (`Options.nodeReplacements`). */
  readonly workflow: ApiWorkflow.ApiWorkflow
  /** The client the request named, whose socket hears how the prompt runs. */
  readonly clientId: string | undefined
  /** The `extra_data` ComfyUI keeps with the prompt, as `/queue` and `/history` give it back. */
  readonly extraData: Readonly<Record<string, unknown>>
  /**
   * The output nodes the request asked ComfyUI to run (its
   * `partial_execution_targets`), or `undefined` when it named none, so
   * that every output node runs.
   */
  readonly outputs: ReadonlyArray<string> | undefined
  /**
   * The output nodes, among those to run, that a loader leaves without its
   * file: ComfyUI does not run them, and refuses the prompt when they are all.
   */
  readonly missingFiles: ReadonlyArray<string>
}

/**
 * What `layerWith` and `layerClientWith` answer in place of the fake's own.
 * Each is optional: left out, the fake answers as `layer` does.
 *
 * @since 0.0.4
 * @category models
 */
export interface Options {
  /**
   * What `GET /object_info` answers, and the classes
   * `GET /object_info/{class}` answers one of. It replaces
   * `Samples.objectInfo`, whose `LoadImage` offers the images in the input
   * folder; this one offers what it says, and, in each input that uploads to
   * the input folder, the files of its kind uploaded since.
   */
  readonly objectInfo?: Readonly<Record<string, unknown>> | undefined
  /** The model folders `GET /models` lists, and the files `GET /models/{folder}` lists in each. */
  readonly models?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
  /**
   * The metadata `GET /view_metadata/{folder}` sends, by folder and file, in
   * place of `modelMetadata`. Only a file `models` (or the fake's own
   * folders) lists has any; a listed file without an entry here has none.
   */
  readonly modelMetadata?:
    | Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>>
    | undefined
  /** What `GET /system_stats` answers, in place of `systemStats`. */
  readonly systemStats?: Readonly<Record<string, unknown>> | undefined
  /**
   * What `GET /features` answers, and the `feature_flags` message a client
   * gets for its own, in place of `serverFeatures`.
   */
  readonly features?: Readonly<Record<string, unknown>> | undefined
  /**
   * Whether ComfyUI runs with `--enable-assets`: whether the Assets API
   * answers, and whether uploads and runs make assets of their files. Left
   * out, it is what `features` says of `assets`, and so false without it, as
   * ComfyUI starts by default.
   */
  readonly assets?: boolean | undefined
  /**
   * Whether ComfyUI runs with `--enable-asset-hashing` too, which it needs to
   * make an asset from a hash (`CreateAssetFromHash`), and to hash what a run
   * writes. False when left out, as ComfyUI starts by default.
   */
  readonly assetHashing?: boolean | undefined
  /**
   * The files the fake's folders hold as it starts, in place of `cat.png` and
   * `dog.png` in the input folder: `GET /view` serves them, and the loaders'
   * check finds them. `outputImage` is there either way.
   */
  readonly files?: ReadonlyArray<StoredFile> | undefined
  /**
   * What `GET /node_replacements` answers, as ComfyUI writes it, in place of
   * `nodeReplacements`.
   */
  readonly nodeReplacements?: Readonly<Record<string, unknown>> | undefined
  /**
   * Decides what each prompt does. The fake calls it in `POST /prompt`, as
   * ComfyUI validates a prompt: after the checks the module doc lists for
   * every body, and before it queues the prompt, so a `Reject` is the
   * answer to that request. Any other outcome plays when the prompt runs,
   * in its turn, and `POST /interrupt` stops it as ComfyUI would: as the next
   * node starts, or as the step that is running ends. Left out, or for a body
   * whose `prompt` is not an object, every prompt is `Default`.
   */
  readonly onPrompt?: ((prompt: Prompt) => Effect.Effect<Outcome, never, Fake>) | undefined
}

/**
 * What the dry run tells the fake besides, whose ComfyUI is one it knows only
 * by what the server said of itself.
 */
export interface FakeOptions extends Options {
  /** The user's saved workflows as it starts, by path, in place of `savedWorkflows`. */
  readonly workflows?: Readonly<Record<string, unknown>> | undefined
  /** Its templates, in place of `gallery`. */
  readonly templates?: typeof gallery | undefined
  /**
   * Whether a loader's file that no `GET /object_info` lists is taken as
   * there: one in a folder of the input folder, or in another of ComfyUI's.
   */
  readonly trustsUnlisted?: boolean | undefined
}

/**
 * A JSON body POSTed to the fake, and the path it was sent to.
 *
 * @since 0.0.5
 * @category models
 */
export interface Post {
  readonly path: string
  readonly body: unknown
}

/**
 * What the fake was sent and holds, for tests to read, and what drives it.
 *
 * @since 0.0.0
 * @category services
 */
export class Fake extends Context.Service<
  Fake,
  {
    /** Every JSON body POSTed to the fake so far, with its path, in order. */
    readonly posts: Effect.Effect<ReadonlyArray<Post>>
    /**
     * The JSON bodies POSTed to one path so far (`/prompt`, `/interrupt`), in
     * order. The fake answers under `/api` too, as ComfyUI does, and names a
     * path here without it either way.
     *
     * @since 0.0.5
     */
    readonly posted: (path: string) => Effect.Effect<ReadonlyArray<unknown>>
    /**
     * The first text message of each WebSocket client, in the order they came:
     * now, then after each change.
     */
    readonly hellos: Stream.Stream<ReadonlyArray<string>>
    /** The class of every `GET /object_info/{class}` so far, in order. */
    readonly classRequests: Effect.Effect<ReadonlyArray<string>>
    /** The user's data files, by path in the user's folder (`workflows/a.json`). */
    readonly files: Effect.Effect<Readonly<Record<string, unknown>>>
    /** The `comfy-user` header of each user data request so far, `""` when absent. */
    readonly users: Effect.Effect<ReadonlyArray<string>>
    /**
     * The raw multipart body of each upload so far, as text, in order.
     *
     * @since 0.0.5
     */
    readonly uploadBodies: Effect.Effect<ReadonlyArray<string>>
    /** Lets prompts with a `Waits` node run, and a running `Busy` one succeed. */
    readonly release: Effect.Effect<void>
    /** Closes every WebSocket from the server side. */
    readonly dropSockets: Effect.Effect<void>
    /**
     * The client id of each open WebSocket, in the order they connected: now,
     * then after each change. A client that connects again before its earlier
     * socket closes is in it twice, though ComfyUI sends only to the later one.
     */
    readonly clients: Stream.Stream<ReadonlyArray<string>>
    /**
     * The workflow of each prompt the fake queued, in the order it queued
     * them. A prompt `POST /prompt` refused is not among them; `posts` holds
     * every body.
     */
    readonly submittedWorkflows: Effect.Effect<ReadonlyArray<ApiWorkflow.ApiWorkflow>>
    /**
     * The files `POST /upload/image`, `/upload/mask` and `/api/assets` wrote
     * that are still there, in the order they were first written, each with
     * its bytes now. An asset uploaded with bytes ComfyUI already has writes
     * none.
     */
    readonly uploads: Effect.Effect<ReadonlyArray<StoredFile>>
    /**
     * Removes every file `uploads` lists, as when ComfyUI's input folder is
     * cleaned, so a workflow that names one names a file that is gone. The
     * assets of those files stay, as missing.
     */
    readonly clearUploads: Effect.Effect<void>
    /**
     * Writes `text` to ComfyUI's output, as one write of its own: Python's
     * `logging` writes an `INFO` line as `"\u{1b}[32m[INFO]\u{1b}[0m got prompt\n"`.
     * The fake keeps it in its log and sends it to the client ids subscribed.
     */
    readonly log: (text: string) => Effect.Effect<void>
    /**
     * Sends every client a message, as ComfyUI and custom nodes do with
     * `PromptServer.instance.send_sync(type, data)`: one of a custom node's own
     * type, or one of ComfyUI's that the fake does not send by itself, such as
     * `chat.waiting`.
     *
     * @since 0.0.5
     */
    readonly send: (type: string, data: Readonly<Record<string, unknown>>) => Effect.Effect<void>
    /**
     * Sends every client the text a node shows on itself, as a node does with
     * `PromptServer.instance.send_progress_text(text, node)`. Without
     * `promptId` it goes as ComfyUI before 0.48.0 sends it.
     *
     * @since 0.0.5
     */
    readonly sendProgressText: (node: string, text: string, promptId?: string) => Effect.Effect<void>
    /** The client ids subscribed to ComfyUI's log: now, then after each change. */
    readonly logSubscribers: Stream.Stream<ReadonlyArray<string>>
  }
>()("effect-comfy/testing/FakeComfy/Fake") {}
