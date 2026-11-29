/**
 * What the events ComfyUI sends mean for one prompt being followed. Pure: a
 * reaction says what to emit, or that the history must be read, and the
 * handler does the reading.
 */
import { Data, Result } from "effect"
import { ServerEvent } from "../ComfyEvents.ts"
import { HistoryEntry, type PromptId, RunEvent } from "../ComfySchema.ts"
import { RunFailed, RunInterrupted } from "../ComfyError.ts"

/**
 * What following a prompt yields: an event, or how the prompt failed. A
 * failure is a value until the stream has emitted everything before it.
 */
export type Step = Result.Result<RunEvent, RunFailed | RunInterrupted>

/** The step that ends a stream: the prompt succeeded or failed. */
export const isLast = (step: Step): boolean => Result.isFailure(step) || RunEvent.guards.Succeeded(step.success)

/** How a finished prompt ends a stream: its outputs, or the matching failure. */
export const finish: (entry: HistoryEntry) => Step = HistoryEntry.match({
  Succeeded: ({ promptId, outputs }) => Result.succeed(RunEvent.cases.Succeeded.make({ promptId, outputs })),
  Failed: ({ promptId, nodeId, nodeType, exceptionType, message }) =>
    Result.fail(new RunFailed({ promptId, nodeId, nodeType, exceptionType, message })),
  Interrupted: ({ promptId, nodeId }) => Result.fail(new RunInterrupted({ promptId, nodeId }))
})

/**
 * The prompt a stream follows. `own` is true when this connection queued it,
 * so ComfyUI sends its events here.
 */
export interface Followed {
  readonly promptId: PromptId
  readonly previews: boolean
  readonly own: boolean
}

/** What one event means for the prompt: a step to emit, nothing, or a look at the history. */
export type Reaction = Data.TaggedEnum<{
  Emit: { readonly step: Step }
  Skip: {}
  ReadHistory: {}
}>

export const Reaction = Data.taggedEnum<Reaction>()

const skip = Reaction.Skip()
const readHistory = Reaction.ReadHistory()
const emit = (event: RunEvent) => Reaction.Emit({ step: Result.succeed(event) })
const fail = (error: RunFailed | RunInterrupted) => Reaction.Emit({ step: Result.fail(error) })

/**
 * What one server event means for one prompt. `latest` is false when newer
 * events are already buffered behind this one.
 */
export const react = (prompt: Followed, event: ServerEvent, latest: boolean): Reaction => {
  const { promptId } = prompt
  const ours = (id: string | undefined) => id === promptId
  return ServerEvent.match(event, {
    // The socket reconnected, so events sent while it was down are lost and
    // the prompt may have finished. Only the latest such event is checked: a
    // stale one would read a history newer than the events buffered after
    // it, and skip them.
    Connected: () => (latest ? readHistory : skip),
    // The queue changed. A prompt another client queued sends this
    // connection no events, so its end shows only in the history. A prompt
    // this connection queued ends with `executing` instead.
    Status: () => (latest && !prompt.own ? readHistory : skip),
    ExecutionStart: (e) => (ours(e.promptId) ? emit(RunEvent.cases.Started.make({ promptId })) : skip),
    ExecutionCached: (e) =>
      ours(e.promptId) && e.nodes.length > 0 ? emit(RunEvent.cases.Cached.make({ promptId, nodes: e.nodes })) : skip,
    // `node: null` comes after ComfyUI wrote the history. Without a prompt
    // id it could be this prompt's end, so the history says.
    Executing: (e) =>
      e.node === null
        ? e.promptId === undefined || ours(e.promptId)
          ? readHistory
          : skip
        : ours(e.promptId)
          ? emit(RunEvent.cases.Executing.make({ promptId, node: e.node }))
          : skip,
    Progress: (e) =>
      ours(e.promptId)
        ? emit(RunEvent.cases.Progress.make({ promptId, node: e.node, value: e.value, max: e.max }))
        : skip,
    Preview: (e) =>
      prompt.previews && ours(e.promptId)
        ? emit(RunEvent.cases.Preview.make({ promptId, node: e.node, format: e.format, image: e.image }))
        : skip,
    Executed: (e) =>
      ours(e.promptId) && e.output !== null
        ? emit(RunEvent.cases.Executed.make({ promptId, node: e.node, output: e.output }))
        : skip,
    ExecutionSuccess: () => skip,
    ExecutionError: (e) =>
      ours(e.promptId)
        ? fail(
            new RunFailed({
              promptId,
              nodeId: e.nodeId,
              nodeType: e.nodeType,
              exceptionType: e.exceptionType,
              message: e.message
            })
          )
        : skip,
    ExecutionBlocked: () => skip,
    ExecutionInterrupted: (e) => (ours(e.promptId) ? fail(new RunInterrupted({ promptId, nodeId: e.nodeId })) : skip)
  })
}
