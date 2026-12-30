/** What a dry run does with a prompt: ComfyUI's check, then a run that gives the images it would. */
import { Array, Effect, Option, Predicate, Random, Record, Ref, String } from "effect"
import * as ComfySchema from "../../ComfySchema.ts"
import type * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"
import * as NodeSpec from "../../workflow/NodeSpec.ts"
import * as Python from "./python.ts"
import * as ValidatePrompt from "./validatePrompt.ts"
import { Fake, type Prompt } from "./fake.ts"
import { outputFolder, pathOf } from "./folders.ts"
import { givesImage } from "./imageOutputs.ts"
import { runOrder } from "./nodes.ts"
import { Outcome } from "./outcome.ts"

export const isSameFile = (a: ComfySchema.ImageRef, b: ComfySchema.ImageRef): boolean =>
  a.filename === b.filename && a.subfolder === b.subfolder && a.type === b.type

/**
 * A node that writes a file: one that saves it in the output folder under a
 * prefix, as `SaveImage` and `SaveAudio` do, or, with none, one that shows an
 * image from the temp folder, as `PreviewImage` does.
 */
interface Writer {
  readonly id: string
  readonly prefix: Option.Option<string>
  readonly isImage: boolean
}

const takesPrefix = (spec: NodeSpec.NodeSpec): boolean =>
  Array.some(spec.inputs, (slot) => slot.name === "filename_prefix")

// A node's `filename_prefix`, or ComfyUI's default for one another node gives.
const prefixOf = (spec: NodeSpec.NodeSpec, node: ApiWorkflow.ApiNode): Option.Option<string> =>
  takesPrefix(spec)
    ? Option.orElseSome(
        Option.filter(Record.get(node.inputs, "filename_prefix"), (prefix) => Predicate.isString(prefix)),
        () => "ComfyUI"
      )
    : Option.none()

// The parts of the path that `get_save_image_path` makes of a prefix: the
// folders, and the start of the name. ComfyUI would first put the date and the
// image's size in place of its tokens (`%year%`, `%width%`, ...).
const pathUnder = (prefix: string) => Python.resolve(outputFolder, prefix)

const climbsOut = (prefix: string): boolean => Option.isNone(Python.within(outputFolder, pathUnder(prefix)))

// How ComfyUI ends a prompt whose node saves outside the output folder, an image or anything else.
const savedOutside = (nodeId: string, prefix: string, outputs: ComfySchema.Outputs) =>
  Outcome.cases.Fail.make({
    nodeId,
    outputs,
    exceptionType: "Exception",
    message: Array.join(
      [
        "**** ERROR: Saving image outside the output folder is not allowed.",
        ` full_output_folder: ${pathOf(Array.dropRight(pathUnder(prefix), 1))}`,
        `         output_dir: ${pathOf(outputFolder)}`
      ],
      "\n"
    )
  })

// The letters `PreviewImage` picks its five from.
const previewLetters = "abcdefghijklmnopqrstupvxyz"

const previewLetter = Effect.map(Random.nextIntBetween(0, previewLetters.length - 1), (index) =>
  String.slice(previewLetters, index, index + 1)
)

const shownImage = Effect.map(Effect.replicateEffect(previewLetter, 5), (letters): ComfySchema.ImageRef => ({
  filename: `ComfyUI_temp_${Array.join(letters, "")}_00001_.png`,
  subfolder: "",
  type: "temp"
}))

/**
 * What the dry run of a ComfyUI with these classes answers to each prompt, as
 * `FakeComfy.Options.onPrompt`. It counts the files it saves, from one prompt
 * to the next.
 */
export const makeOnPrompt = Effect.fnUntraced(function* (objectInfo: NodeSpec.ObjectInfo) {
  const classes = ValidatePrompt.classesOf(objectInfo)
  const writerClasses = Record.filter(
    NodeSpec.fromObjectInfo(objectInfo),
    (spec) => givesImage(spec) || (spec.outputNode && takesPrefix(spec))
  )
  const counters = yield* Ref.make<Readonly<Record<string, number>>>({})

  // As `get_save_image_path` counts them: from 1, for each folder and name, whatever the file is.
  const savedFile = Effect.fnUntraced(function* (prefix: string) {
    const parts = Array.drop(pathUnder(prefix), outputFolder.length)
    const key = Array.join(parts, "/")
    const counter = yield* Ref.modify(counters, (all) => {
      const next = Option.getOrElse(Record.get(all, key), () => 0) + 1
      return [next, Record.set(all, key, next)] as const
    })
    const image: ComfySchema.ImageRef = {
      filename: `${Option.getOrElse(Array.last(parts), () => ".")}_${String.padStart(`${counter}`, 5, "0")}_.png`,
      subfolder: Array.join(Array.dropRight(parts, 1), "/"),
      type: "output"
    }
    return image
  })

  // The nodes of a prompt that will write a file, in the order they run.
  const writers = ({ missingFiles, outputs, workflow }: Prompt): ReadonlyArray<Writer> => {
    const needed = Array.difference(ValidatePrompt.outputNodes(classes, workflow, outputs), missingFiles)
    return Array.getSomes(
      Array.map(runOrder(workflow, needed), (id) =>
        Option.gen(function* () {
          const node = yield* Record.get(workflow, id)
          const spec = yield* Record.get(writerClasses, node.class_type)
          return { id, prefix: prefixOf(spec, node), isImage: givesImage(spec) }
        })
      )
    )
  }

  return Effect.fnUntraced(function* (prompt: Prompt): Effect.fn.Return<Outcome, never, Fake> {
    const fake = yield* Fake
    const uploads = yield* fake.uploads
    const refused = ValidatePrompt.validatePrompt(classes, prompt.workflow, prompt.outputs, (name) =>
      Array.some(uploads, ({ file }) => isSameFile(file, ComfySchema.fileRef(name)))
    )
    if (Option.isSome(refused)) {
      return Outcome.cases.Reject.make(refused.value)
    }
    // A node that saves outside the output folder ends the prompt, so those
    // after it write nothing, and count nothing.
    const [written, rest] = Array.span(
      writers(prompt),
      ({ prefix }) => !Option.exists(prefix, (each) => climbsOut(each))
    )
    const outputs = Record.fromEntries(
      Array.getSomes(
        yield* Effect.forEach(written, ({ id, isImage, prefix }) =>
          Effect.map(Option.match(prefix, { onNone: () => shownImage, onSome: (each) => savedFile(each) }), (file) =>
            isImage ? Option.some([id, { images: [file] }] as const) : Option.none()
          )
        )
      )
    )
    return Option.match(
      Option.flatMap(Array.head(rest), ({ id, prefix }) =>
        Option.map(prefix, (each) => savedOutside(id, each, outputs))
      ),
      { onNone: () => Outcome.cases.Succeed.make({ outputs }), onSome: (failure): Outcome => failure }
    )
  })
})
