/**
 * The workflows that are open in `comfy app`: the files named on the command
 * line, workflows saved in ComfyUI, and files dropped on the page.
 *
 * Each is read and described once for all the pages that show it. A file is
 * looked at again and again only while a page shows it, and a look that was
 * begun goes on when that page is closed, so that a page that is loaded again
 * finds it.
 */
import {
  Array,
  Clock,
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Match,
  Option,
  Path,
  Predicate,
  RcMap,
  Ref,
  Result,
  Schedule,
  Schema,
  Semaphore,
  Stream,
  String,
  SubscriptionRef
} from "effect"
import { Digest } from "effect/crypto"
import { ComfyClient, type ComfyError, ComfySchema } from "effect-comfy"
import type { RunRecord } from "effect-comfy/records"
import { ApiWorkflow, EditorWorkflow, Template } from "effect-comfy/workflow"
import { readTemplate, readWorkflowFile } from "../internal/workflows.ts"
import { AppRuns } from "./AppRuns.ts"
import { DocumentChanged, DocumentNotFound, NotAWorkflow, type StoreFailed } from "./contract/AppRpcs.ts"
import {
  type Document,
  DocumentId,
  type DocumentKind,
  type DocumentName,
  DocumentState,
  type Form,
  Opening,
  Revision
} from "./contract/AppSchema.ts"
import { troubleOf, troublesOf, unreadable } from "./Troubles.ts"

/** What a run of a workflow needs. */
export interface Opened {
  readonly name: DocumentName
  /** `Inline`, with the workflow as it was read. */
  readonly source: ComfySchema.TemplateSource
  readonly settings: Template.Settings | undefined
  /** Its `touched` is empty: that is looked up for the page alone. */
  readonly form: Form
  /** As `comfy run` records it, with the absolute path of a file. */
  readonly recordSource: RunRecord.Source
}

export class Documents extends Context.Service<
  Documents,
  {
    /** The workflows that are open, in the order they were opened. */
    readonly names: Effect.Effect<ReadonlyArray<DocumentName>>
    /** The workflows saved in ComfyUI. */
    readonly saved: Effect.Effect<ReadonlyArray<ComfySchema.WorkflowEntry>, ComfyError.ComfyRequestError>
    /** Opens one more. One that is saved in ComfyUI is read when it is first watched. */
    readonly open: (
      opening: Opening
    ) => Effect.Effect<DocumentName, NotAWorkflow | StoreFailed | ComfyError.ComfyRequestError>
    /** A workflow now and after each change, read again after each change of its file. */
    readonly watch: (id: DocumentId) => Stream.Stream<Document, DocumentNotFound>
    /** Reads it and asks ComfyUI about it again. Ends when that is answered. */
    readonly check: (id: DocumentId) => Effect.Effect<void, DocumentNotFound>
    /** What was read for `revision`, unless the file is another by now. */
    readonly forRun: (id: DocumentId, revision: Revision) => Effect.Effect<Opened, DocumentNotFound | DocumentChanged>
  }
>()("comfy/app/Documents") {}

export interface Options {
  /** The workflow files to open. */
  readonly files: ReadonlyArray<string>
  /** Whether ComfyUI is started when it is needed, which `Checking` tells the page. */
  readonly onDemand?: boolean | undefined
}

/** A workflow as it was read. */
interface Content {
  readonly revision: Revision
  readonly source: ComfySchema.TemplateSource
  readonly settings: Template.Settings | undefined
}

/** What is known of a workflow. `content` is what was read last, and `form` the last good one. */
interface Known {
  readonly state: DocumentState
  readonly content: Content | undefined
  readonly form: Form | undefined
}

type Unread = NotAWorkflow | ComfyError.WorkflowNotFound | ComfyError.ComfyRequestError

type Ask = <A, E>(call: Effect.Effect<A, E>) => Effect.Effect<A, E>

interface Open {
  readonly name: DocumentName
  readonly recordSource: RunRecord.Source
  /** The files it is read from. None for one that is not in a file here. */
  readonly files: ReadonlyArray<string>
  /** Reads it. A call to ComfyUI goes through `ask`. */
  readonly read: (ask: Ask) => Effect.Effect<Content, Unread>
  /** Nothing before the first look. */
  readonly known: SubscriptionRef.SubscriptionRef<Option.Option<Known>>
  /** Whether ComfyUI was asked about it. The first time may start ComfyUI. */
  readonly asked: Ref.Ref<boolean>
  readonly oneAtATime: Semaphore.Semaphore
}

const utf8 = new TextEncoder()
const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))
const decodeWorkflow = Schema.decodeEffect(Schema.fromJsonString(ApiWorkflow.ApiWorkflow))

const { Checking, Ready, Refused, Unanswered, Unreadable } = DocumentState.cases
const { Inline } = ComfySchema.TemplateSource.cases
const isSettled = DocumentState.isAnyOf(["Ready", "Refused"])

const stateOf = (error: Unread | Template.TemplateInvalid | EditorWorkflow.ConversionFailed): DocumentState =>
  Match.valueTags(error, {
    NotAWorkflow: ({ reason }) => Unreadable.make({ message: reason }),
    WorkflowNotFound: ({ message }) => Unreadable.make({ message }),
    TemplateInvalid: (invalid) => Refused.make({ problems: troublesOf(invalid) }),
    ConversionFailed: (failed) => Refused.make({ problems: troublesOf(failed) }),
    ComfyRequestError: ({ message }) => Unanswered.make({ message })
  })

// Any JSON object can be read as a workflow, such as a `package.json`.
const holdsNodes = (workflow: ApiWorkflow.ApiWorkflow): boolean =>
  EditorWorkflow.isEditorFormat(workflow) || Array.isReadonlyArrayNonEmpty(Template.classTypes(workflow))

const withId = (all: ReadonlyArray<Open>, id: DocumentId): Option.Option<Open> =>
  Array.findFirst(all, ({ name }) => name.id === id)

/** Opens `files`. Nothing is read, and ComfyUI not asked, until one is watched. */
export const layer = (
  options: Options
): Layer.Layer<Documents, never, ComfyClient.ComfyClient | FileSystem.FileSystem | Path.Path | AppRuns> =>
  Layer.effect(
    Documents,
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const runs = yield* AppRuns
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const platform = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
      const { digestHex } = yield* Digest.Digest
      const scope = yield* Effect.scope
      const documents = yield* Ref.make<ReadonlyArray<Open>>([])

      const hash = (text: string) =>
        Effect.map(digestHex(Digest.sha256, utf8.encode(text)), (hex) => String.slice(hex, 0, 16))

      const contentOf = Effect.fnUntraced(function* (
        source: ComfySchema.TemplateSource,
        settings?: Template.Settings
      ): Effect.fn.Return<Content, NotAWorkflow> {
        if (!ComfySchema.TemplateSource.guards.Inline(source) || !holdsNodes(source.workflow)) {
          return yield* new NotAWorkflow({ reason: "This holds no workflow" })
        }
        // Of what the file says, so a save that changes nothing makes no new form.
        const text = yield* Effect.orDie(toJson([source.workflow, settings ?? null]))
        return { revision: Revision.make(yield* hash(text)), source, settings }
      })

      const find = (id: DocumentId) =>
        Effect.flatMap(Ref.get(documents), (all) =>
          Effect.fromOption(withId(all, id), () => new DocumentNotFound({ id }))
        )

      // `key` tells it from the others of its kind. One that is open already stays.
      const add = Effect.fnUntraced(function* (
        kind: DocumentKind,
        key: string,
        { name, ...rest }: Pick<Open, "files" | "read" | "recordSource"> & { readonly name: string }
      ) {
        const id = DocumentId.make(yield* hash(`${kind}:${key}`))
        const opened: Open = {
          ...rest,
          name: { id, kind, name },
          known: yield* SubscriptionRef.make(Option.none<Known>()),
          asked: yield* Ref.make(false),
          oneAtATime: yield* Semaphore.make(1)
        }
        return yield* Ref.modify(documents, (all) =>
          Option.match(withId(all, id), {
            onNone: () => [opened.name, Array.append(all, opened)] as const,
            onSome: (there) => [there.name, all] as const
          })
        )
      })

      const openFile = (file: string) => {
        // Where `readTemplate` looks for them.
        const settingsName = `${path.basename(file, path.extname(file))}.template.json`
        const read = readTemplate(file, Option.none()).pipe(
          // It does not say which of the two files its error is about.
          Effect.catch((error) =>
            Effect.flatMap(Effect.isSuccess(readWorkflowFile(file)), (isAboutSettings) =>
              Effect.fail(
                new NotAWorkflow({
                  reason: isAboutSettings ? `${settingsName}: ${unreadable(error)}` : unreadable(error)
                })
              )
            )
          ),
          Effect.flatMap(({ settings, source }) => contentOf(source, settings)),
          Effect.provideContext(platform)
        )
        return add("file", file, {
          name: path.basename(file),
          files: [file, path.join(path.dirname(file), settingsName)],
          read: () => read,
          recordSource: { kind: "file", name: file }
        })
      }

      const openSaved = (saved: ComfySchema.WorkflowPath) =>
        add("saved", saved, {
          name: saved,
          files: [],
          read: (ask) =>
            Effect.flatMap(ask(comfy("GetWorkflow", { path: saved })), (workflow) =>
              contentOf(Inline.make({ workflow }))
            ),
          recordSource: { kind: "saved", name: saved }
        })

      const openDropped = Effect.fnUntraced(function* (name: string, text: string) {
        const workflow = yield* Effect.mapError(
          decodeWorkflow(text),
          (error) => new NotAWorkflow({ reason: unreadable(error) })
        )
        const content = yield* contentOf(Inline.make({ workflow }))
        return yield* add("dropped", content.revision, {
          name,
          files: [],
          read: () => Effect.succeed(content),
          recordSource: { kind: "file", name }
        })
      })

      // Reads a workflow, and asks ComfyUI about it when it is not as it was, or in any case when `again`.
      const lookOnce = Effect.fnUntraced(function* ({ asked, known, read }: Open, again: boolean) {
        const last = yield* SubscriptionRef.get(known)
        const before = Option.getOrUndefined(last)
        const mayStart = again || !(yield* Ref.get(asked))
        // What is not new stays.
        const set = (state: DocumentState, found?: { readonly content: Content; readonly form?: Form }) =>
          SubscriptionRef.set(
            known,
            Option.some<Known>({ content: before?.content, form: before?.form, ...found, state })
          )
        const ask = <A, E>(call: Effect.Effect<A, E>, found?: { readonly content: Content }): Effect.Effect<A, E> =>
          Clock.currentTimeMillis.pipe(
            Effect.tap(() => Ref.set(asked, true)),
            Effect.flatMap((since) =>
              set(Checking.make({ since, starts: mayStart && options.onDemand === true }), found)
            ),
            Effect.andThen(mayStart ? call : ComfyClient.ifRunning(call))
          )

        const answer = yield* Effect.result(read((call) => ask(call)))
        if (Result.isFailure(answer)) {
          // One that is saved in a ComfyUI that is stopped now stays as it was read.
          const isKept =
            !again && before?.content !== undefined && Predicate.isTagged(answer.failure, "ComfyRequestError")
          return yield* isKept ? SubscriptionRef.set(known, last) : set(stateOf(answer.failure))
        }
        const content = answer.success
        if (!again && Option.exists(last, (was) => was.content?.revision === content.revision && isSettled(was.state))) {
          return yield* SubscriptionRef.set(known, last)
        }
        // A file that was broken for a while.
        if (!again && before?.form?.revision === content.revision) {
          return yield* set(Ready.make({}), { content })
        }
        const { revision, settings, source } = content
        return yield* ask(comfy("DescribeTemplate", { source, settings, withProblems: true }), { content }).pipe(
          Effect.matchEffect({
            onFailure: (error) => set(stateOf(error), { content }),
            onSuccess: ({ description, parameters, problems }) =>
              set(Ready.make({}), {
                content,
                form: {
                  revision,
                  description,
                  parameters,
                  problems: Array.map(problems ?? [], (problem) => troubleOf(problem)),
                  touched: []
                }
              })
          })
        )
      })

      // In the scope of the app, and not of the page that waits for it.
      const look = (open: Open, again: boolean) =>
        Effect.flatMap(Effect.forkIn(open.oneAtATime.withPermit(lookOnce(open, again)), scope), (fiber) =>
          Fiber.join(fiber)
        )

      // The clock and not `fs.watch`: an editor may put another file in the place of this one, and a mounted
      // folder may tell of no change.
      const follow = Effect.fnUntraced(function* (open: Open) {
        const stamps = Effect.forEach(open.files, (file) =>
          Effect.option(Effect.map(fs.stat(file), ({ ino, mtime, size }) => ({ ino, mtime, size })))
        )
        // From before the first look, to see a change that comes during it.
        const first = yield* stamps
        yield* look(open, false)
        if (Array.isReadonlyArrayNonEmpty(open.files)) {
          yield* Stream.succeed(first).pipe(
            Stream.concat(Stream.fromEffectSchedule(stamps, Schedule.spaced("500 millis"))),
            Stream.changes,
            Stream.drop(1),
            // Longer than from one look to the next, so a file that is still being written is left alone.
            Stream.debounce("600 millis"),
            Stream.runForEach(() => look(open, false))
          )
        }
      })

      // One follower for all the pages that watch a workflow, which ends with the last of them.
      const watched = yield* RcMap.make({
        lookup: (id: DocumentId) => Effect.tap(find(id), (open) => Effect.forkScoped(follow(open)))
      })

      // The inputs that runs changed are looked up each time: a run may have ended since the form was made.
      const documentOf = (name: DocumentName, { form, state }: Known): Effect.Effect<Document> =>
        form === undefined
          ? Effect.succeed({ ...name, state })
          : Effect.map(runs.touched(name.id), (touched) => ({ ...name, state, form: { ...form, touched } }))

      yield* Effect.forEach(options.files, (file) => openFile(path.resolve(file)), { discard: true })

      return Documents.of({
        names: Effect.map(Ref.get(documents), (all) => Array.map(all, ({ name }) => name)),
        saved: ComfyClient.ifRunning(comfy("ListWorkflows")),
        open: (opening) =>
          Opening.match(opening, {
            Saved: ({ path: saved }) => openSaved(saved),
            Dropped: ({ name, text }) => openDropped(name, text)
          }),
        watch: (id) =>
          Stream.unwrap(
            Effect.map(RcMap.get(watched, id), ({ known, name }) =>
              SubscriptionRef.changes(known).pipe(
                // A look that found nothing new puts back what was there.
                Stream.changesWith((one, other) => one === other),
                Stream.filterMap((latest) => Result.fromOption(latest, () => undefined)),
                Stream.mapEffect((latest) => documentOf(name, latest))
              )
            )
          ),
        check: (id) => Effect.flatMap(find(id), (open) => look(open, true)),
        forRun: Effect.fnUntraced(function* (id: DocumentId, revision: Revision) {
          const { files, known, name, read, recordSource } = yield* find(id)
          const last = Option.getOrUndefined(yield* SubscriptionRef.get(known))
          const content = last?.content
          const form = last?.form
          // The file can have changed since the last look. While it can't be read, what the page shows is run.
          const now = Array.isReadonlyArrayNonEmpty(files)
            ? yield* Effect.option(read((call) => call))
            : Option.none<Content>()
          const newest = Option.getOrElse(now, () => content)?.revision
          if (
            content === undefined ||
            form === undefined ||
            newest !== revision ||
            content.revision !== revision ||
            form.revision !== revision
          ) {
            return yield* new DocumentChanged({ revision: newest })
          }
          return { name, source: content.source, settings: content.settings, form, recordSource }
        })
      })
    })
  ).pipe(Layer.provide(Digest.layerWebCrypto))
