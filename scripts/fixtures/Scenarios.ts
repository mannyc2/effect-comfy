/**
 * What the recorder asks ComfyUI, and in what order.
 *
 * The scenarios queue prompts that run on a CPU without models, from nodes
 * every ComfyUI has: `EmptyImage` makes frames, `ColorTransfer` works
 * through them one by one (so ComfyUI reports progress) and takes a
 * DynamicCombo input, `SaveImage` writes them, and `RegexReplace` raises on
 * a pattern that does not compile. The exchanges then ask every REST
 * endpoint the library uses, including the answers it must handle: missing
 * files, conflicts, rejected prompts, refused queries and odd paths.
 */
import { Array, Effect, Option, Schema, String } from "effect"
import type { Transcript } from "../../packages/effect-comfy/test/recorded/Recording.ts"
import { ends, type Exchanging, isAbout, type Messages, type Request, Session, type SessionError } from "./Session.ts"

/** The prompt id of scenario prompt `n`, fixed so recordings compare. */
export const promptId = (n: number) => `00000000-0000-4000-8000-${String.padStart(`${n}`, 12, "0")}`

/** Frames of `size` pixels, color-matched one by one to a reference, then saved. */
export const colorPrompt = (options: {
  readonly frames: number
  readonly size: number
  readonly method: "reinhard_lab" | "mkl_lab" | "histogram"
  readonly prefix: string
}) => ({
  "1": {
    class_type: "EmptyImage",
    inputs: { width: options.size, height: options.size, batch_size: options.frames, color: 0xc0_40_20 }
  },
  "2": { class_type: "EmptyImage", inputs: { width: 8, height: 8, batch_size: 1, color: 0x20_60_c0 } },
  "3": {
    class_type: "ColorTransfer",
    inputs: {
      image_target: ["1", 0],
      image_ref: ["2", 0],
      method: options.method,
      // A DynamicCombo: the choice, and the inputs it brings under dotted names.
      source_stats: "target_frame",
      "source_stats.target_index": 0,
      strength: 0.5
    }
  },
  "4": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: options.prefix } }
})

/** The prompt the success and cached scenarios queue. */
export const successPrompt = colorPrompt({ frames: 4, size: 64, method: "histogram", prefix: "fixture" })

/** A string node that raises, because the pattern does not compile. */
export const failingPrompt = {
  "1": {
    class_type: "RegexReplace",
    inputs: {
      string: "effect-comfy",
      regex_pattern: "(",
      replace: "",
      case_insensitive: true,
      multiline: false,
      dotall: false,
      count: 0
    }
  },
  "2": { class_type: "PreviewAny", inputs: { source: ["1", 0] } }
}

/** Enough frames that the prompt is still running when it is interrupted. */
export const slowPrompt = colorPrompt({ frames: 96, size: 512, method: "mkl_lab", prefix: "interrupted" })

/** A prompt that is deleted from the queue before it runs. */
export const pendingPrompt = {
  "1": { class_type: "EmptyImage", inputs: { width: 8, height: 8, batch_size: 1, color: 0 } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "never" } }
}

/** The image the success scenario saves first. */
export const savedImage = "fixture_00001_.png"

export interface Scenario {
  readonly name: string
  readonly description: string
  readonly prompts: Readonly<Record<string, unknown>>
  readonly run: (clientId: string, messages: Messages, exchange: Exchanging) => Effect.Effect<void, SessionError>
}

const queue = (
  exchange: Exchanging,
  clientId: string,
  id: string,
  prompt: unknown,
  extra: Readonly<Record<string, unknown>> = {}
) =>
  exchange(`queue ${id}`, {
    method: "POST",
    url: "/prompt",
    json: { prompt, prompt_id: id, client_id: clientId, extra_data: extra }
  })

/**
 * The scenarios, in the order they run: each one's prompts start from what
 * the earlier ones left (the cached scenario reruns the success prompt).
 * `workflow` is the success prompt in the editor's format, which the editor
 * sends with a prompt so that the images it saves carry it.
 */
export const scenarios = (workflow: unknown): ReadonlyArray<Scenario> => [
  {
    name: "success",
    description:
      "A prompt that runs: ColorTransfer reports progress frame by frame, SaveImage saves four images. Queued as the editor queues it, with the workflow in extra_pnginfo, so the images carry both.",
    prompts: { [promptId(1)]: successPrompt },
    run: (clientId, messages, exchange) =>
      Effect.gen(function* () {
        yield* queue(exchange, clientId, promptId(1), successPrompt, { extra_pnginfo: { workflow } })
        yield* messages.until("the end of the success prompt", ends(promptId(1)))
      })
  },
  {
    name: "cached",
    description: "The success prompt again: every node's output is cached, so nothing runs.",
    prompts: { [promptId(2)]: successPrompt },
    run: (clientId, messages, exchange) =>
      Effect.gen(function* () {
        yield* queue(exchange, clientId, promptId(2), successPrompt, { extra_pnginfo: { workflow } })
        yield* messages.until("the end of the cached prompt", ends(promptId(2)))
      })
  },
  {
    name: "error",
    description: "A node raises while it runs: RegexReplace on a pattern that does not compile.",
    prompts: { [promptId(3)]: failingPrompt },
    run: (clientId, messages, exchange) =>
      Effect.gen(function* () {
        yield* queue(exchange, clientId, promptId(3), failingPrompt)
        yield* messages.until("the end of the failing prompt", ends(promptId(3)))
      })
  },
  {
    name: "interrupt",
    description:
      "A slow prompt, and one queued behind it. Once the first reports progress: the queue, the jobs and each of the two jobs are read, the pending one is deleted, the queue is read again, and the running one is interrupted.",
    prompts: { [promptId(4)]: slowPrompt, [promptId(5)]: pendingPrompt },
    run: (clientId, messages, exchange) =>
      Effect.gen(function* () {
        yield* queue(exchange, clientId, promptId(4), slowPrompt)
        yield* queue(exchange, clientId, promptId(5), pendingPrompt)
        yield* messages.until("progress of the slow prompt", isAbout("progress", promptId(4)))
        yield* exchange("queue while running", { method: "GET", url: "/queue" })
        yield* exchange("jobs while running", { method: "GET", url: "/api/jobs" })
        yield* exchange("the running job", { method: "GET", url: `/api/jobs/${promptId(4)}` })
        yield* exchange("the pending job", { method: "GET", url: `/api/jobs/${promptId(5)}` })
        yield* exchange("delete the pending prompt", { method: "POST", url: "/queue", json: { delete: [promptId(5)] } })
        yield* exchange("queue after the delete", { method: "GET", url: "/queue" })
        yield* exchange("interrupt the running prompt", {
          method: "POST",
          url: "/interrupt",
          json: { prompt_id: promptId(4) }
        })
        yield* messages.until("the end of the slow prompt", ends(promptId(4)))
      })
  }
]

/** Records every scenario, each on its own WebSocket client. */
export const recordScenarios = Effect.fn("recordScenarios")(function* (workflow: unknown) {
  const session = yield* Session
  return yield* Effect.forEach(scenarios(workflow), (scenario) => {
    const clientId = `fixtures-${scenario.name}`
    return Effect.map(
      session.transcript(clientId, (messages, exchange) => scenario.run(clientId, messages, exchange)),
      (recorded): Transcript => ({
        scenario: scenario.name,
        description: scenario.description,
        clientId,
        prompts: scenario.prompts,
        ...recorded
      })
    )
  })
})

const segment = (path: string) => encodeURIComponent(path)

// The id the editor gave the saved workflow, which ComfyUI files a job under
// when the prompt carries the workflow.
const decodeWorkflowId = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }))
const workflowIdOf = (workflow: unknown) =>
  Option.match(decodeWorkflowId(workflow), { onNone: () => "none", onSome: ({ id }) => id })

/**
 * `GET /api/jobs` and `/api/jobs/{id}`, once every scenario's prompt has
 * ended: the success and cached prompts completed (both with the workflow),
 * the failing one failed, the interrupted one cancelled, the deleted one
 * gone. Each filter, sort and page once, and each query ComfyUI refuses.
 */
const jobExchanges = (workflow: unknown): ReadonlyArray<readonly [string, Request]> => [
  ["jobs", { method: "GET", url: "/api/jobs" }],
  ["jobs, two after the first", { method: "GET", url: "/api/jobs?limit=2&offset=1" }],
  ["jobs, oldest first", { method: "GET", url: "/api/jobs?sort_order=asc" }],
  ["failed and cancelled jobs", { method: "GET", url: "/api/jobs?status=failed,cancelled" }],
  // The cached prompt ran nothing, so it took less time than the success prompt.
  [
    "completed jobs, shortest first",
    { method: "GET", url: "/api/jobs?status=completed&sort_by=execution_duration&sort_order=asc" }
  ],
  ["jobs of the saved workflow", { method: "GET", url: `/api/jobs?workflow_id=${workflowIdOf(workflow)}` }],
  ["jobs of an unknown workflow", { method: "GET", url: "/api/jobs?workflow_id=unknown" }],
  ["jobs from a negative offset", { method: "GET", url: "/api/jobs?offset=-1&limit=1" }],
  ["jobs sorted by an unknown key", { method: "GET", url: "/api/jobs?sort_by=name" }],
  ["jobs in an unknown order", { method: "GET", url: "/api/jobs?sort_order=up" }],
  ["jobs of an unknown status", { method: "GET", url: "/api/jobs?status=done" }],
  ["jobs with a limit of zero", { method: "GET", url: "/api/jobs?limit=0" }],
  ["jobs with a limit that is no number", { method: "GET", url: "/api/jobs?limit=ten" }],
  ["jobs from an offset that is no number", { method: "GET", url: "/api/jobs?offset=x" }],
  ["the success job", { method: "GET", url: `/api/jobs/${promptId(1)}` }],
  ["the failed job", { method: "GET", url: `/api/jobs/${promptId(3)}` }],
  ["the cancelled job", { method: "GET", url: `/api/jobs/${promptId(4)}` }],
  ["the deleted job", { method: "GET", url: `/api/jobs/${promptId(5)}` }],
  ["an unknown job", { method: "GET", url: `/api/jobs/${promptId(99)}` }]
]

// A mask for `fixture.png`, which the exchanges upload as an input first.
const fixtureRef = '{"filename":"fixture.png","subfolder":"","type":"input"}'

const uploadMask = (name: string, image: Uint8Array, fields: Readonly<Record<string, string>>): Request => ({
  method: "POST",
  url: "/upload/mask",
  form: { image: { name, bytes: image }, type: "input", ...fields }
})

/**
 * `POST /upload/mask`, after the image uploads: ComfyUI writes the original
 * with the mask's alpha, names a second upload anew because what it stored
 * differs from the mask, answers 200 and writes nothing when the original is
 * not there, and raises when it cannot read `original_ref` or its type.
 */
const maskExchanges = (image: Uint8Array): ReadonlyArray<readonly [string, Request]> => [
  ["upload a mask", uploadMask("fixture-mask.png", image, { subfolder: "clipspace", original_ref: fixtureRef })],
  ["the mask", { method: "GET", url: "/view?filename=fixture-mask.png&type=input&subfolder=clipspace" }],
  [
    "the mask's alpha",
    { method: "GET", url: "/view?filename=fixture-mask.png&type=input&subfolder=clipspace&channel=a" }
  ],
  [
    "upload the mask again",
    uploadMask("fixture-mask.png", image, { subfolder: "clipspace", original_ref: fixtureRef })
  ],
  [
    "a mask whose original is not there",
    uploadMask("orphan-mask.png", image, { original_ref: '{"filename":"missing.png","type":"input"}' })
  ],
  ["the mask whose original is not there", { method: "GET", url: "/view?filename=orphan-mask.png&type=input" }],
  ["a mask without original_ref", uploadMask("bad-mask.png", image, {})],
  [
    "a mask whose original has an unknown type",
    uploadMask("bad-mask.png", image, { original_ref: '{"filename":"fixture.png","type":"nowhere"}' })
  ]
]

/**
 * Prompts `POST /prompt` rejects, one way each.
 */
const rejected: ReadonlyArray<readonly [string, unknown]> = [
  ["an unknown node class", { "1": { class_type: "NoSuchNode", inputs: {} } }],
  ["no output node", { "1": successPrompt["1"] }],
  [
    "values out of range or not among the choices",
    {
      ...successPrompt,
      "1": { class_type: "EmptyImage", inputs: { width: 0, height: 64, batch_size: 1, color: 0 } },
      "3": {
        ...successPrompt["3"],
        inputs: { ...successPrompt["3"].inputs, method: "nope", source_stats: "nope" }
      }
    }
  ],
  ["a required input missing", { "1": { class_type: "SaveImage", inputs: { filename_prefix: "missing" } } }],
  [
    "a link to a node that is not there",
    { "1": { class_type: "SaveImage", inputs: { images: ["99", 0], filename_prefix: "dangling" } } }
  ]
]

/**
 * Every exchange that does not belong to a scenario, in order, after the
 * saved image is read (`Record.ts`). `image` is that PNG, uploaded back as
 * an input.
 */
export const exchanges = (workflow: unknown, image: Uint8Array): ReadonlyArray<readonly [string, Request]> => [
  ["queue info", { method: "GET", url: "/prompt" }],
  ["queue", { method: "GET", url: "/queue" }],
  ["features", { method: "GET", url: "/features" }],
  ["one node class", { method: "GET", url: "/object_info/EmptyImage" }],
  ["an unknown node class", { method: "GET", url: "/object_info/NoSuchNode" }],
  ["model folders", { method: "GET", url: "/models" }],
  ["an empty model folder", { method: "GET", url: "/models/checkpoints" }],
  ["an unknown model folder", { method: "GET", url: "/models/no_such_folder" }],
  ["embeddings", { method: "GET", url: "/embeddings" }],
  ["custom node templates", { method: "GET", url: "/api/workflow_templates" }],
  ["users", { method: "GET", url: "/users" }],
  ["settings", { method: "GET", url: "/settings" }],
  ...Array.map(rejected, ([name, prompt]): readonly [string, Request] => [
    `reject ${name}`,
    { method: "POST", url: "/prompt", json: { prompt, client_id: "fixtures-rejected" } }
  ]),
  ["history of the success prompt", { method: "GET", url: `/history/${promptId(1)}` }],
  ["history of the cached prompt", { method: "GET", url: `/history/${promptId(2)}` }],
  ["history of the failing prompt", { method: "GET", url: `/history/${promptId(3)}` }],
  ["history of the interrupted prompt", { method: "GET", url: `/history/${promptId(4)}` }],
  ["history of the deleted prompt", { method: "GET", url: `/history/${promptId(5)}` }],
  ["history of an unknown prompt", { method: "GET", url: "/history/unknown" }],
  ["the latest history entry", { method: "GET", url: "/history?max_items=1" }],
  ...jobExchanges(workflow),
  ["a missing image", { method: "GET", url: "/view?filename=missing.png&type=output&subfolder=" }],
  ["an image outside the output folder", { method: "GET", url: "/view?filename=..%2F..%2Fmain.py&type=output" }],
  ["an unknown folder type", { method: "GET", url: `/view?filename=${savedImage}&type=nowhere` }],
  ["workflows before any are saved", { method: "GET", url: "/v2/userdata?path=workflows" }],
  [
    "save a workflow",
    {
      method: "POST",
      url: `/userdata/${segment("workflows/fixture.json")}?overwrite=true&full_info=true`,
      json: workflow
    }
  ],
  [
    "save over it without overwrite",
    { method: "POST", url: `/userdata/${segment("workflows/fixture.json")}?overwrite=false`, json: workflow }
  ],
  [
    "save one in a subfolder, without full_info",
    { method: "POST", url: `/userdata/${segment("workflows/sub/nested.json")}`, json: workflow }
  ],
  [
    "save one whose name has a percent escape",
    { method: "POST", url: `/userdata/${segment("workflows/a%41.json")}?full_info=true`, json: workflow }
  ],
  ["read a workflow", { method: "GET", url: `/userdata/${segment("workflows/fixture.json")}` }],
  ["read a missing workflow", { method: "GET", url: `/userdata/${segment("workflows/missing.json")}` }],
  ["read outside the user folder", { method: "GET", url: `/userdata/${segment("../comfy.settings.json")}` }],
  [
    "read through an encoded dot-dot",
    { method: "GET", url: `/userdata/${segment("workflows/%2e%2e/%2e%2e/comfy.settings.json")}` }
  ],
  ["list workflows", { method: "GET", url: "/userdata?dir=workflows&recurse=true&split=false&full_info=true" }],
  ["list workflows, names only", { method: "GET", url: "/userdata?dir=workflows&recurse=true" }],
  ["list workflows (v2)", { method: "GET", url: "/v2/userdata?path=workflows" }],
  [
    "move a workflow",
    {
      method: "POST",
      url: `/userdata/${segment("workflows/fixture.json")}/move/${segment("workflows/moved.json")}?full_info=true`
    }
  ],
  [
    "move onto an existing workflow without overwrite",
    {
      method: "POST",
      url: `/userdata/${segment("workflows/moved.json")}/move/${segment("workflows/sub/nested.json")}?overwrite=false`
    }
  ],
  [
    "move a missing workflow",
    { method: "POST", url: `/userdata/${segment("workflows/gone.json")}/move/${segment("workflows/x.json")}` }
  ],
  ["delete a workflow", { method: "DELETE", url: `/userdata/${segment("workflows/moved.json")}` }],
  ["delete a missing workflow", { method: "DELETE", url: `/userdata/${segment("workflows/moved.json")}` }],
  [
    "upload an image",
    { method: "POST", url: "/upload/image", form: { image: { name: "fixture.png", bytes: image }, type: "input" } }
  ],
  [
    "upload it again",
    { method: "POST", url: "/upload/image", form: { image: { name: "fixture.png", bytes: image }, type: "input" } }
  ],
  [
    "upload it again, overwriting",
    {
      method: "POST",
      url: "/upload/image",
      form: { image: { name: "fixture.png", bytes: image }, type: "input", overwrite: "true" }
    }
  ],
  [
    "upload into a subfolder",
    {
      method: "POST",
      url: "/upload/image",
      form: { image: { name: "fixture.png", bytes: image }, type: "input", subfolder: "sub" }
    }
  ],
  ["the uploaded image", { method: "GET", url: "/view?filename=fixture.png&type=input&subfolder=" }],
  ["the uploaded image's colors", { method: "GET", url: "/view?filename=fixture.png&type=input&channel=rgb" }],
  ["the uploaded image's alpha", { method: "GET", url: "/view?filename=fixture.png&type=input&channel=a" }],
  [
    "the uploaded image, for a channel ComfyUI does not know",
    { method: "GET", url: "/view?filename=fixture.png&type=input&channel=alpha" }
  ],
  ["LoadImage after the uploads", { method: "GET", url: "/object_info/LoadImage" }],
  ...maskExchanges(image),
  ["delete an unknown prompt from the queue", { method: "POST", url: "/queue", json: { delete: ["unknown"] } }],
  ["clear the queue", { method: "POST", url: "/queue", json: { clear: true } }],
  ["interrupt a prompt that is not running", { method: "POST", url: "/interrupt", json: { prompt_id: "unknown" } }],
  ["interrupt whatever runs", { method: "POST", url: "/interrupt", json: {} }],
  ["delete an unknown history entry", { method: "POST", url: "/history", json: { delete: ["unknown"] } }],
  ["free memory", { method: "POST", url: "/free", json: { unload_models: false, free_memory: false } }]
]
