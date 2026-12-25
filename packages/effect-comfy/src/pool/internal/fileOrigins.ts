/**
 * Names the backend on the files its answers hold (`ImageRef.backend`), so
 * that a caller who hands one back gets that file, and not another backend's
 * of the same name.
 */
import { Array, Effect, Record, Schema, Stream } from "effect"
import { ServerEvent } from "../../ComfyEvents.ts"
import {
  type ChatMessage,
  FolderType,
  type ImageRef,
  type JobPreviewOutput,
  type NodeOutput,
  type Outputs,
  RunEvent
} from "../../ComfySchema.ts"
import type { BackendProcedures } from "../../internal/operations.ts"
import type { BackendId } from "../PoolSchema.ts"

// A file as a node's output lists it, whatever else a custom node says of it.
const isFile = Schema.is(Schema.Struct({ filename: Schema.String, subfolder: Schema.String, type: FolderType }))

/**
 * `procedures` with `backend` on every output and temp file they answer with.
 * An input file gets none: the pool copies it to the backends that need it,
 * so its name means one file on all of them.
 */
export const withFileOrigins = (backend: BackendId, procedures: BackendProcedures): BackendProcedures => {
  const file = <A extends Pick<ImageRef, "type">>(ref: A): A => (ref.type === "input" ? ref : { ...ref, backend })
  const nodeOutput = (output: NodeOutput): NodeOutput =>
    Record.map(output, (value) =>
      Array.isArray(value) ? Array.map(value, (entry) => (isFile(entry) ? file(entry) : entry)) : value
    )
  const holding = <A extends { readonly outputs: Outputs }>(value: A): A => ({
    ...value,
    outputs: Record.map(value.outputs, (output) => nodeOutput(output))
  })
  const preview = (shown: JobPreviewOutput): JobPreviewOutput =>
    shown.filename === undefined || shown.type === "input" ? shown : { ...shown, backend }
  const previewing = <A extends { readonly previewOutput?: JobPreviewOutput | undefined }>(job: A): A =>
    job.previewOutput === undefined ? job : { ...job, previewOutput: preview(job.previewOutput) }
  const chat = (message: ChatMessage): ChatMessage => ({
    ...message,
    replacements: Array.map(message.replacements, (part) => ({
      ...part,
      items: Array.map(part.items, (item) => file(item))
    }))
  })
  const running = <E>(events: Stream.Stream<RunEvent, E>): Stream.Stream<RunEvent, E> =>
    Stream.map(events, (event) =>
      RunEvent.guards.Executed(event)
        ? { ...event, output: nodeOutput(event.output) }
        : RunEvent.guards.Succeeded(event)
          ? holding(event)
          : event
    )
  const reporting = (event: ServerEvent): ServerEvent => {
    if (ServerEvent.guards.Executed(event)) {
      return event.output === null ? event : { ...event, output: nodeOutput(event.output) }
    }
    if (ServerEvent.guards.ChatOutput(event)) {
      return { ...event, message: chat(event.message) }
    }
    return ServerEvent.guards.ChatWaiting(event)
      ? { ...event, history: Array.map(event.history, (message) => chat(message)) }
      : event
  }

  return {
    ...procedures,
    Run: (payload) => running(procedures.Run(payload)),
    RunTemplate: (payload) => running(procedures.RunTemplate(payload)),
    WatchPrompt: (payload) => running(procedures.WatchPrompt(payload)),
    Events: (payload) => Stream.map(procedures.Events(payload), (event) => reporting(event)),
    GetHistory: (payload) =>
      Effect.map(procedures.GetHistory(payload), (entries) => Array.map(entries, (entry) => holding(entry))),
    ListJobs: (payload) =>
      Effect.map(procedures.ListJobs(payload), (page) => ({
        ...page,
        jobs: Array.map(page.jobs, (job) => previewing(job))
      })),
    GetJob: (payload) =>
      Effect.map(procedures.GetJob(payload), ({ outputs, ...job }) => ({
        ...previewing(job),
        ...(outputs === undefined ? {} : holding({ outputs }))
      })),
    UploadImage: (payload) => Effect.map(procedures.UploadImage(payload), (ref) => file(ref)),
    UploadMask: (payload) => Effect.map(procedures.UploadMask(payload), (ref) => file(ref))
  }
}
