/**
 * Whether ComfyUI runs a node of a class though nothing reads it. A node of any
 * other class it leaves out without a word.
 */
import { Cache, Duration, Effect, Exit, Option, Record } from "effect"
import { type ComfyClient, ifRunning } from "../../ComfyClient.ts"
import { type ComfyRequestError, PromptValidationError } from "../../ComfyError.ts"
import { replacementFor } from "../../internal/replaceNodes.ts"
import * as NodeSpec from "../../workflow/NodeSpec.ts"

// More node classes than any server has.
const CAPACITY = 4096

/** The spec of the class that ComfyUI runs for a node of `classType`, or none when it has no such class. */
const specThatRuns = Effect.fnUntraced(function* (comfy: ComfyClient["Service"], classType: string) {
  const specOf = (name: string) =>
    Effect.map(comfy("GetObjectInfo", { nodeClass: name }), (info) =>
      Option.map(Record.get(info, name), (definition) => NodeSpec.fromDefinition(name, definition))
    )
  const spec = yield* specOf(classType)
  if (Option.isSome(spec)) {
    return spec
  }
  // `POST /api/prompt` puts the first replacement in the place of a class it lacks.
  return yield* Option.match(replacementFor(yield* comfy("GetNodeReplacements"), classType), {
    onNone: () => Effect.succeedNone,
    onSome: ({ newClass }) => specOf(newClass)
  })
})

const missing = (classType: string, nodeId: string) =>
  new PromptValidationError({
    message: `This ComfyUI does not have ${classType}. Install the custom node that provides it. If it is installed, ComfyUI's log says why it does not work.`,
    errorType: "missing_node_type",
    extraInfo: { nodeId, classType },
    nodeErrors: {}
  })

/** Asks the ComfyUI of `comfy`, and remembers what it said of each class it has. */
export const makeRunsAlone = (comfy: ComfyClient["Service"]) =>
  Effect.map(
    Cache.makeWith(
      (classType: string) =>
        Effect.map(ifRunning(specThatRuns(comfy, classType)), (spec) => Option.map(spec, (found) => found.outputNode)),
      {
        capacity: CAPACITY,
        // A definition that fails can work the next time.
        timeToLive: (exit) => (Exit.isSuccess(exit) && Option.isSome(exit.value) ? Duration.infinity : Duration.zero)
      }
    ),
    (answers) =>
      (classType: string, nodeId: string): Effect.Effect<boolean, ComfyRequestError | PromptValidationError> =>
        // ComfyUI refuses a class that it neither has nor replaces, but leaves
        // out one whose definition fails. `GetObjectInfo` gives nothing for
        // either, so both are refused here.
        Effect.flatMap(Cache.get(answers, classType), (runs) =>
          Effect.mapError(Effect.fromOption(runs), () => missing(classType, nodeId))
        )
  )
