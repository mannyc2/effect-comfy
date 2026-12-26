/** What a dry run does with a prompt: ComfyUI's check, then a run that gives the images it would. */
import { Array, Effect, Option, Predicate, Random, Record, Ref, Schema, String } from "effect"
import * as ComfySchema from "../../ComfySchema.ts"
import * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"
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
 * A node that gives an image: one that saves it in the output folder under a
 * prefix, as `SaveImage` does, or, with none, one that shows it from the temp
 * folder, as `PreviewImage` does.
 */
interface ImageNode {
  readonly id: string
  readonly prefix: Option.Option<string>
}

const decodeNode = Schema.decodeUnknownOption(ApiWorkflow.ApiNode)

// A node's `filename_prefix`, or ComfyUI's default for one another node gives.
const prefixOf = (spec: NodeSpec.NodeSpec, node: ApiWorkflow.ApiNode): Option.Option<string> =>
  Array.some(spec.inputs, (slot) => slot.name === "filename_prefix")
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

// How ComfyUI ends a prompt whose node saves outside the output folder.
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
 * `FakeComfy.Options.onPrompt`. It counts the images it saves, from one prompt
 * to the next.
 */
export const makeOnPrompt = Effect.fnUntraced(function* (objectInfo: NodeSpec.ObjectInfo) {
  const classes = ValidatePrompt.classesOf(objectInfo)
  const imageClasses = Record.filter(NodeSpec.fromObjectInfo(objectInfo), (spec) => givesImage(spec))
  const counters = yield* Ref.make<Readonly<Record<string, number>>>({})

  // As `get_save_image_path` counts them: from 1, for each folder and name.
  const savedImage = Effect.fnUntraced(function* (prefix: string) {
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

  // The nodes of a prompt that will give an image, in the order they run.
  const imageNodes = ({ missingFiles, outputs, workflow }: Prompt): ReadonlyArray<ImageNode> => {
    const needed = Array.difference(ValidatePrompt.outputNodes(classes, workflow, outputs), missingFiles)
    return Array.getSomes(
      Array.map(runOrder(workflow, needed), (id) =>
        Option.gen(function* () {
          const node = yield* Option.flatMap(Record.get(workflow, id), (value) => decodeNode(value))
          const spec = yield* Record.get(imageClasses, node.class_type)
          return { id, prefix: prefixOf(spec, node) }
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
      imageNodes(prompt),
      ({ prefix }) => !Option.exists(prefix, (each) => climbsOut(each))
    )
    const outputs = Record.fromEntries(
      yield* Effect.forEach(written, ({ id, prefix }) =>
        Effect.map(
          Option.match(prefix, { onNone: () => shownImage, onSome: (each) => savedImage(each) }),
          (image) => [id, { images: [image] }] as const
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
