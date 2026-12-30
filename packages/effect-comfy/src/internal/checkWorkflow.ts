/**
 * The one check of a workflow that a call is given. It is made where the call is
 * handled, before the call asks ComfyUI or a backend for anything, so it answers
 * alike in process, through a pool and over the network, and a call that a pool
 * makes for another is not checked again.
 */
import { Context, Effect, Option, Schema, Stream } from "effect"
import { PromptValidationError } from "../ComfyError.ts"
import { TemplateSource } from "../ComfySchema.ts"
import { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import { EditorWorkflow } from "../workflow/EditorWorkflow.ts"
import * as Workflow from "../workflow/Workflow.ts"
import { type Procedures, withCallDetails } from "./callDetails.ts"

const decodeApi = Schema.decodeUnknownEffect(ApiWorkflow)
const decodeEditor = Schema.decodeUnknownEffect(EditorWorkflow)

const checked =
  <A>(decode: (workflow: unknown) => Effect.Effect<A, { readonly message: string }>) =>
  (workflow: unknown, which = ""): Effect.Effect<A, PromptValidationError> =>
    Effect.mapError(
      // Decoding starts as `decode` is called, so a check that is left out must not call it.
      Effect.suspend(() => decode(workflow)),
      ({ message }) =>
        new PromptValidationError({ errorType: "invalid_workflow", message: `${which}${message}`, nodeErrors: {} })
    )

/** A workflow in the API format, or why it is none. */
export const checkApi = checked((workflow) => decodeApi(workflow))

/** A workflow in either format, or why it is none. */
export const checkEither = checked((workflow) => Workflow.decode(workflow))

const checkEditor = checked((workflow) => decodeEditor(workflow))

// A saved or gallery workflow is checked once it is read.
const checkSource = (source: TemplateSource): Effect.Effect<unknown, PromptValidationError> =>
  TemplateSource.guards.Inline(source) ? checkEither(source.workflow) : Effect.void

// What the call being handled was given, once that is checked. A pool hands a
// call on to a backend, whose handle checks what it is given too.
const Checked = Context.Reference<Option.Option<unknown>>("effect-comfy/internal/checkWorkflow/Checked", {
  defaultValue: () => Option.none()
})

type Check = Effect.Effect<unknown, PromptValidationError>

const checkOnce = (given: unknown, check: Check) =>
  Effect.flatMap(Checked, (before) => (Option.exists(before, (known) => known === given) ? Effect.void : check))

const effectOf = <A, E, R>(given: unknown, check: Check, call: () => Effect.Effect<A, E, R>) =>
  Effect.flatMap(checkOnce(given, check), () => Effect.provideService(call(), Checked, Option.some(given)))

const streamOf = <A, E, R>(given: unknown, check: Check, call: () => Stream.Stream<A, E, R>) =>
  Stream.unwrap(Effect.map(checkOnce(given, check), () => Stream.provideService(call(), Checked, Option.some(given))))

/**
 * `calls`, each of which fails when it is given something other than the
 * workflow it takes. What is passed on is what the caller gave, not the copy
 * that decoding makes.
 */
export const checkingWorkflows = <E, R>(calls: Procedures<E, R>): Procedures<E, R> => ({
  ...calls,
  QueuePrompt: (asked) => effectOf(asked.workflow, checkApi(asked.workflow), () => calls.QueuePrompt(asked)),
  Run: (asked) => streamOf(asked.workflow, checkApi(asked.workflow), () => calls.Run(asked)),
  DescribeTemplate: (asked) => effectOf(asked.source, checkSource(asked.source), () => calls.DescribeTemplate(asked)),
  RunTemplate: (asked) => streamOf(asked.source, checkSource(asked.source), () => calls.RunTemplate(asked)),
  SaveWorkflow: (asked) => effectOf(asked.workflow, checkEditor(asked.workflow), () => calls.SaveWorkflow(asked))
})

/** `procedures` as a client reaches them: checked, and with each call's details on its span. */
export const forCallers = <E, R>(procedures: Procedures<E, R>): Procedures<E, R> =>
  checkingWorkflows(withCallDetails(procedures))
