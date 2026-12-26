/**
 * Properties checked over generated inputs. Each one was seen to fail with a
 * planted bug before it was trusted; the bug is named beside it.
 */
import { assert, describe, it, layer } from "@effect/vitest"
import {
  Arbitrary,
  Array,
  Effect,
  Exit,
  Match,
  Option,
  Order,
  Predicate,
  Record,
  Result,
  Schema,
  Stream,
  String
} from "effect"
import { ComfyEvents, ComfyRpcs, ComfySchema } from "../src/index.ts"
import { NodeCodegen } from "../src/graph/index.ts"
import { EditorWorkflow, NodeSpec, Template } from "../src/workflow/index.ts"
import { closest } from "../src/internal/closest.ts"
import { callStream, erase, procedures } from "../src/internal/erasedRpc.ts"
import { Reaction, react } from "../src/internal/follow.ts"
import * as Wire from "../src/internal/wire.ts"
import { objectInfo } from "../src/testing/Samples.ts"
import { client, Env } from "./ComfyRpcEnv.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const nodeSpecs = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(objectInfo).pipe(
  Effect.map((info) => NodeSpec.fromObjectInfo(info)),
  Effect.orDie
)

// API-format nodes over the fixture's classes and one the server lacks, with
// values, links and nonsense mixed in.
const ApiNodes = Schema.Record(
  Schema.String.check(Schema.isMaxLength(3)),
  Schema.Struct({
    class_type: Schema.Literals([...Record.keys(objectInfo), "NotInstalled"]),
    inputs: Schema.Record(
      Schema.String.check(Schema.isMaxLength(12)),
      Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Tuple([Schema.String, Schema.Int])])
    )
  })
)

describe("follow.react", () => {
  // Planted bug: ExecutionError without the `ours` check emitted another prompt's failure.
  it.prop(
    "never emits for an event about another prompt",
    { event: ComfyEvents.ServerEvent, followed: ComfySchema.PromptId, previews: Schema.Boolean, own: Schema.Boolean },
    ({ event, followed, previews, own }) => {
      const other = "promptId" in event && event.promptId !== followed
      const reaction = react({ promptId: followed, previews, own }, event)
      return !other || !Reaction.$is("Emit")(reaction)
    }
  )

  // Planted bug: `executing` with no node (the prompt finished) was skipped, so the stream never ended.
  it.prop(
    "never skips the end of the followed prompt",
    { event: ComfyEvents.ServerEvent, previews: Schema.Boolean, own: Schema.Boolean },
    ({ event, previews, own }) => {
      const followed = ("promptId" in event ? event.promptId : undefined) ?? ComfySchema.PromptId.make("p")
      const reaction = react({ promptId: followed, previews, own }, event)
      const ends =
        ComfyEvents.ServerEvent.isAnyOf(["ExecutionError", "ExecutionInterrupted"])(event) ||
        (ComfyEvents.ServerEvent.guards.Executing(event) && event.nodeId === null)
      return !ends || !Reaction.$is("Skip")(reaction)
    }
  )
})

describe("Template.make", () => {
  // Planted bug: a node's class read from the specs without a lookup died on a class the server lacks.
  it.effect.prop("checks any API-format workflow without dying", { workflow: ApiNodes }, ({ workflow }) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(Template.make(workflow, yield* nodeSpecs))
      assert.isFalse(Exit.hasDies(exit))
      if (Exit.isSuccess(exit)) {
        for (const parameter of exit.value.parameters) {
          assert.isTrue(Record.has(workflow, parameter.nodeId))
        }
      }
    })
  )
})

const sorted = (entries: ReadonlyArray<ComfySchema.QueueEntry>) =>
  Array.every(Array.zip(entries, Array.drop(entries, 1)), ([a, b]) => a.queueNumber <= b.queueNumber)

describe("wire", () => {
  // Planted bug: toQueue kept ComfyUI's order, which is not the queue order.
  it.prop("orders the queue by number and finds every queued prompt", { queue: Wire.RawQueue }, ({ queue }) => {
    const ordered = Wire.toQueue(queue)
    return (
      sorted(ordered.pending) &&
      sorted(ordered.running) &&
      Array.every([...queue.queue_running, ...queue.queue_pending], (item) =>
        Option.isSome(Wire.findItem(queue, item[1]))
      )
    )
  })
})

// Names that are easy to get wrong as object keys, identifiers or export
// names, mixed with any string.
const name = Arbitrary.schema(
  Schema.Union([
    Schema.Literals([
      "__proto__",
      "toString",
      "constructor",
      "delete",
      "delete1",
      "default",
      "Graph",
      "generatedFrom",
      "generatedFrom1",
      "a b",
      'say "hi"',
      "\\",
      // An identifier with a joiner, a filler that is an identifier on its own, and a tag character.
      "a\u{200C}b",
      "\u{3164}",
      "x\u{E0041}",
      "1st",
      "",
      "\ud800"
    ]),
    Schema.String
  ])
)

// Node classes keyed by class type, with those names as class and input names.
const nodeClasses = Arbitrary.map(
  Arbitrary.array(
    Arbitrary.all({
      spec: Arbitrary.schema(NodeSpec.NodeSpec),
      classType: name,
      inputs: Arbitrary.array(name, { maxLength: 4 })
    }),
    { maxLength: 6 }
  ),
  (classes) =>
    Record.fromEntries(
      Array.map(classes, ({ classType, inputs, spec }) => [
        classType,
        { ...spec, classType, inputs: Array.zipWith(spec.inputs, inputs, (slot, input) => ({ ...slot, name: input })) }
      ])
    )
)

const decodeNode = Schema.decodeUnknownOption(
  Schema.Struct({
    classType: Schema.String,
    inputs: Schema.Record(Schema.String, Schema.Unknown)
  })
)

// What a module exports, when it is a node class: a function, whose own
// properties say what the class is.
const generatedNode = (value: unknown) => decodeNode(Object.assign({}, value))

const GeneratedModule = Schema.Record(Schema.String, Schema.Unknown)

const Metadata = Schema.Struct({ hashes: Schema.Record(Schema.String, Schema.String) })

// Runs a generated module, with `Graph` from this package, and reads its exports.
const load = (source: string) =>
  Effect.promise(
    (): Promise<unknown> => import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`)
  ).pipe(
    Effect.flatMap((module) => Schema.decodeUnknownEffect(GeneratedModule)(module)),
    Effect.orDie
  )

const importFrom = new URL("../src/graph/index.ts", import.meta.url).href

// A class is exported under its real name too, unless that is the metadata's
// name or not one a module can export (a lone surrogate).
const exportedAs = (classType: string): boolean => classType !== "generatedFrom" && String.isWellFormed(classType)

describe("NodeCodegen", () => {
  // Planted bug: the hash entry read only bare and quoted keys, so `["__proto__"]` was dropped.
  it.prop("reads back the hash it records for every class", { specs: nodeClasses }, ({ specs }) => {
    const generated = NodeCodegen.generate(specs)
    assert.deepStrictEqual(NodeCodegen.recordedHashes(generated.source), Option.some(generated.hashes))
  })

  // Planted bug: a key was written with Codegen.propertyKey alone, which writes a name with a joiner bare.
  it.prop("writes no character the no-invisible-characters rule reports", { specs: nodeClasses }, ({ specs }) => {
    assert.notMatch(NodeCodegen.generate(specs).source, /\p{Default_Ignorable_Code_Point}/u)
  })

  // Planted bug: a key written as plain `__proto__` set the prototype, so the input was lost.
  // It also found that a class name with a lone surrogate was exported under that name, which no module can load,
  // and, with `delete1` and `generatedFrom1` among the names, that `delete` was given `delete1`, another class's
  // real name, which the module then exported twice.
  it.effect.prop(
    "writes a module that runs and exports every class with its inputs",
    { specs: nodeClasses },
    ({ specs }) =>
      Effect.gen(function* () {
        const generated = NodeCodegen.generate(specs, { importFrom })
        const exports = yield* load(generated.source)
        const metadata = yield* Schema.decodeUnknownEffect(Metadata)(exports["generatedFrom"])
        assert.deepStrictEqual(metadata.hashes, generated.hashes)
        const nodes = Array.getSomes(Array.map(Record.values(exports), (value) => generatedNode(value)))
        for (const spec of Record.values(specs)) {
          const node = Array.findFirst(nodes, (candidate) => candidate.classType === spec.classType)
          assert.isTrue(Option.isSome(node), spec.classType)
          if (Option.isSome(node)) {
            assert.deepStrictEqual(
              Array.sort(Record.keys(node.value.inputs), Order.String),
              Array.sort(Array.dedupe(Array.map(spec.inputs, (slot) => slot.name)), Order.String)
            )
          }
          if (exportedAs(spec.classType)) {
            const named = Option.flatMap(Record.get(exports, spec.classType), (value) => generatedNode(value))
            assert.deepStrictEqual(
              Option.map(named, (found) => found.classType),
              Option.some(spec.classType)
            )
          }
        }
      })
  )
})

// A bound, a value near it, or any small integer: values at the bounds are
// where off-by-one checks go wrong.
const BoundedCase = Schema.Struct({
  min: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: -50, maximum: 50 }))),
  max: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: -50, maximum: 50 }))),
  near: Schema.Literals(["min", "max", "any"]),
  offset: Schema.Literals([-1, -0.5, 0, 0.5, 1]),
  any: Schema.Int.check(Schema.isBetween({ minimum: -60, maximum: 60 }))
})

const numberSpec = (kind: "Int" | "Float", min: number | undefined, max: number | undefined): NodeSpec.InputSpec =>
  kind === "Int"
    ? NodeSpec.InputSpec.cases.Int.make({ min, max, control: false })
    : NodeSpec.InputSpec.cases.Float.make({ min, max, control: false })

const accepts = (spec: NodeSpec.InputSpec, value: unknown): boolean =>
  Option.exists(NodeSpec.valueSchema(spec), (schema) => Schema.is(schema)(value))

describe("NodeSpec.valueSchema", () => {
  // Planted bug: the max checked with isLessThan, which refused the max itself.
  it.prop(
    "takes a number exactly when it is in range, and an integer for Int",
    { kind: Schema.Literals(["Int", "Float"]), at: BoundedCase },
    ({ at, kind }) => {
      const base = at.near === "min" ? (at.min ?? at.any) : at.near === "max" ? (at.max ?? at.any) : at.any
      const value = base + at.offset
      const inRange = (at.min === undefined || value >= at.min) && (at.max === undefined || value <= at.max)
      const expected = inRange && (kind === "Float" || globalThis.Number.isInteger(value))
      return accepts(numberSpec(kind, at.min, at.max), value) === expected
    },
    // Cheap, and the bounds are hit only now and then, so run it often.
    { arbitrary: { runs: 1000 } }
  )

  // Planted bug: the choices were turned into text, so the choice 7 was refused.
  it.prop(
    "takes exactly the choices",
    {
      options: Schema.Array(NodeSpec.Choice),
      value: NodeSpec.Choice,
      pick: Schema.Int.check(Schema.isBetween({ minimum: -1, maximum: 4 }))
    },
    ({ options, pick, value }) => {
      const candidate = Option.getOrElse(Array.get(options, pick), () => value)
      const combo = NodeSpec.InputSpec.cases.Combo.make({ options, control: false })
      return accepts(combo, candidate) === Array.some(options, (option) => option === candidate)
    }
  )
})

// An input that takes a value, and a value it takes.
const ValuedInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("Int"),
    value: Schema.Int.check(Schema.isBetween({ minimum: -1e6, maximum: 1e6 }))
  }),
  Schema.Struct({ kind: Schema.Literal("Float"), value: Schema.Finite }),
  Schema.Struct({ kind: Schema.Literal("Boolean"), value: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("String"), value: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("Combo"),
    options: Schema.NonEmptyArray(NodeSpec.Choice),
    index: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 7 }))
  })
])

type SpecAndValue = readonly [NodeSpec.InputSpec, string | number | boolean]

const specAndValue: (input: typeof ValuedInput.Type) => SpecAndValue = Match.type<typeof ValuedInput.Type>().pipe(
  Match.discriminatorsExhaustive("kind")({
    Int: ({ kind, value }): SpecAndValue => [numberSpec(kind, undefined, undefined), value],
    Float: ({ kind, value }): SpecAndValue => [numberSpec(kind, undefined, undefined), value],
    Boolean: ({ value }): SpecAndValue => [NodeSpec.InputSpec.cases.Boolean.make({}), value],
    String: ({ value }): SpecAndValue => [
      NodeSpec.InputSpec.cases.String.make({ multiline: false, dynamicPrompts: false }),
      value
    ],
    Combo: ({ index, options }): SpecAndValue => [
      NodeSpec.InputSpec.cases.Combo.make({ options, control: false }),
      Option.getOrElse(Array.get(options, index), () => Array.headNonEmpty(options))
    ]
  })
)

const Scalar = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean])

describe("NodeSpec.fromText", () => {
  // Planted bug: a Combo choice matched with ===, so the choice 7 typed as "7" was not found.
  it.prop(
    "reads a value the input takes, typed as text, back to a value it takes",
    { input: ValuedInput },
    ({ input }) => {
      const [spec, value] = specAndValue(input)
      const text = `${value}`
      const read = NodeSpec.fromText(spec, text)
      return accepts(spec, read) && Schema.is(Scalar)(read) && `${read}` === text
    }
  )
})

// Path parts that are easy to get wrong, mixed with any string.
const PathPart = Schema.Union([
  Schema.Literals(["", ".", "..", ".index.json", ".hidden", "a\\b", "fox.json", "portraits", "a.json.bak"]),
  Schema.String
])

const encodes = Option.liftThrowable((text: string) => encodeURIComponent(text))

// Path parts with what a URL escapes, and what ComfyUI decodes twice. Text
// with a lone surrogate is no file name, and no URL can carry it.
const EscapePart = Schema.Union([
  Schema.Literals(["%", "%41", "100%", "%2F", "%25", "a b", "#x", "?q", "ü", "+"]),
  Schema.String.check(Schema.makeFilter((text: string) => Option.isSome(encodes(text)) || "well-formed text"))
])

const unquote = Option.liftThrowable((text: string) => decodeURIComponent(text))

// As ComfyUI reads a user data path: its router decodes the segment after
// `/userdata/`, and `user_manager.py` decodes a path with a `%` in it once more.
const comfyUserPath = (url: string): Option.Option<string> =>
  Option.flatMap(unquote(String.slice(url, "/api/userdata/".length)), (once) =>
    String.includes(once, "%") ? unquote(once) : Option.some(once)
  )

describe("closest", () => {
  // Planted bug: candidates were compared without lowering their case, so
  // "A" given for "A" also brought in every candidate one edit away.
  it.prop(
    "suggests at most three candidates, and only the ones equal to the given text when there is one",
    {
      candidates: Schema.Array(Schema.String.check(Schema.isMaxLength(6))),
      given: Schema.String.check(Schema.isMaxLength(6)),
      pick: Schema.Int.check(Schema.isBetween({ minimum: -1, maximum: 8 }))
    },
    ({ candidates, given, pick }) => {
      const wanted = Option.getOrElse(Array.get(candidates, pick), () => given)
      const suggested = closest(wanted, candidates, (each) => [each])
      const same = (candidate: string) => String.toLowerCase(candidate) === String.toLowerCase(wanted)
      return (
        suggested.length <= 3 &&
        Array.every(suggested, (each) => Array.contains(candidates, each)) &&
        (Array.some(candidates, (each) => same(each))
          ? suggested.length > 0 && Array.every(suggested, (each) => same(each))
          : true)
      )
    },
    { arbitrary: { runs: 500 } }
  )
})

describe("WorkflowPath", () => {
  // Planted bug: the check for hidden parts looked only at the file name, so .hidden/fox.json passed.
  it.prop(
    "takes exactly the relative paths to a .json file with no hidden, empty, . or .. part",
    { parts: Schema.NonEmptyArray(PathPart).check(Schema.isMaxLength(4)) },
    ({ parts }) => {
      const path = Array.join(parts, "/")
      const expected =
        !String.includes(path, "\\") &&
        Array.every(
          String.split(path, "/"),
          (part) => part !== "" && part !== "." && part !== ".." && !String.startsWith(part, ".")
        ) &&
        String.endsWith(path, ".json")
      return Option.isSome(ComfySchema.WorkflowPath.makeOption(path)) === expected
    },
    { arbitrary: { runs: 500 } }
  )

  // Planted bug: `%` escaped once, as for any URL, so ComfyUI saved a%41.json as aA.json
  // (recorded from ComfyUI 0.46.0 in test/recorded).
  it.prop(
    "addresses every workflow path so that ComfyUI reads back that path, `%` included",
    { parts: Schema.NonEmptyArray(EscapePart).check(Schema.isMaxLength(3)) },
    ({ parts }) =>
      Option.match(ComfySchema.WorkflowPath.makeOption(`${Array.join(parts, "/")}.json`), {
        onNone: () => true,
        onSome: (path) =>
          Option.contains(comfyUserPath(Wire.workflowUrl(path)), `workflows/${path}`) &&
          Option.contains(comfyUserPath(String.split(Wire.moveUrl(path, path), "/move/")[0] ?? ""), `workflows/${path}`)
      }),
    { arbitrary: { runs: 500 } }
  )
})

// Small editor graphs over a few ids, so links, reroutes, primitives, muted
// and bypassed nodes and unknown classes meet each other often.
const ids = Schema.Literals(["1", "2", 3])
const slot = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 }))
const linkId = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))
const inputNames = Schema.Literals([
  "model",
  "clip",
  "samples",
  "images",
  "image",
  "vae",
  "seed",
  "text",
  "positive",
  "latent_image"
])

const EditorGraph = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      id: ids,
      type: Schema.Literals([...Record.keys(objectInfo), "Reroute", "PrimitiveNode", "Note", "NotInstalled"]),
      mode: Schema.Literals([0, 2, 4]),
      inputs: Schema.optional(
        Schema.Array(
          Schema.Struct({
            name: inputNames,
            type: Schema.optional(Schema.String),
            link: Schema.optional(Schema.NullOr(linkId))
          })
        )
      ),
      outputs: Schema.optional(
        Schema.Array(
          Schema.Struct({
            name: Schema.String,
            type: Schema.optional(Schema.String),
            links: Schema.optional(Schema.NullOr(Schema.Array(linkId)))
          })
        )
      ),
      // By name, so a class need not have every one, as a list of values by position would.
      widgets_values_named: Schema.Record(inputNames, Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]))
    })
  ).check(Schema.isMaxLength(6)),
  links: Schema.Array(Schema.Tuple([linkId, ids, slot, ids, slot, Schema.String])).check(Schema.isMaxLength(6))
})

const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Finite]))

describe("EditorWorkflow.toApi", () => {
  // Planted bug: a muted node was followed like any other, so an input it fed linked to a node the result leaves out.
  it.effect.prop(
    "converts any editor graph or reports why, and links only to nodes it keeps",
    { graph: EditorGraph },
    ({ graph }) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(EditorWorkflow.toApi(graph, yield* nodeSpecs))
        assert.isFalse(Exit.hasDies(exit))
        if (Exit.isSuccess(exit)) {
          for (const node of Record.values(exit.value)) {
            assert.isTrue(Record.has(objectInfo, node.class_type))
            for (const value of Record.values(node.inputs)) {
              if (isLink(value)) {
                assert.isTrue(Record.has(exit.value, value[0]), `a link to ${value[0]}, which the result does not have`)
              }
            }
          }
        }
      }),
    // A muted node feeding a node that is kept is a rare shape, so run it often; even so a run of
    // 3000 misses the planted bug now and then. The runs take under a second alone, and more than
    // the default five seconds beside the hook's typecheck and lint on a busy machine.
    { arbitrary: { runs: 3000 }, timeout: 60_000 }
  )
})

// API-format nodes over the fixture's classes and an editor-only one, with
// inputs named as the classes' are (and one that none has), holding values
// or links among the same few ids.
const apiId = Schema.Literals(["1", "2", "3", "x"])
const ApiNodeList = Schema.Array(
  Schema.Tuple([
    apiId,
    Schema.Literals([...Record.keys(objectInfo), "Reroute"]),
    Schema.Array(
      Schema.Tuple([
        Schema.Literals([
          "image",
          "images",
          "filename_prefix",
          "seed",
          "steps",
          "text",
          "clip",
          "samples",
          "vae",
          "width",
          "scale_by",
          "mask",
          "upload",
          "nope"
        ]),
        Schema.Union([
          Schema.String,
          Schema.Literals(["20", " 0.5"]),
          Schema.Finite,
          Schema.Boolean,
          Schema.Tuple([apiId, Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))])
        ])
      ])
    ).check(Schema.isMaxLength(4))
  ])
).check(Schema.isMaxLength(5))

// Prompts made of the characters the editor reads in a dynamic prompt.
const PromptText = Schema.Array(Schema.Literals(["a", " ", "{", "}", "|", "/", "*", "\\", "\n"])).check(
  Schema.isMaxLength(12)
)

// What `toApi` gives back for a value: the editor makes a number of a text in a
// number's widget, as ComfyUI does of the text when it runs.
const givenBack = (value: unknown, back: unknown): unknown =>
  Predicate.isString(value) && Predicate.isNumber(back) ? Number(value) : value

describe("EditorWorkflow.fromApi", () => {
  // Planted bug: a value for an input that is only a socket was dropped, so toApi sent the workflow without it.
  it.effect.prop(
    "converts any API workflow or reports why, keeping every input, and makes the same workflow from what toApi gives back",
    { nodes: ApiNodeList },
    ({ nodes }) =>
      Effect.gen(function* () {
        const specs = yield* nodeSpecs
        const workflow = Record.fromEntries(
          Array.map(nodes, ([id, classType, inputs]) => [
            id,
            { class_type: classType, inputs: Record.fromEntries(inputs) }
          ])
        )
        const exit = yield* Effect.exit(EditorWorkflow.fromApi(workflow, specs))
        assert.isFalse(Exit.hasDies(exit))
        if (Exit.isSuccess(exit)) {
          const api = yield* EditorWorkflow.toApi(yield* EditorWorkflow.decode(exit.value), specs)
          // "x" is the one id that is no whole number, so it is numbered after the others.
          const kept = Array.filter(Record.keys(workflow), (id) => id !== "x")
          const renamed = (id: string) =>
            id === "x" ? `${Array.reduce(kept, 0, (last, each) => Math.max(last, Number(each))) + 1}` : id
          for (const [id, node] of Record.toEntries(workflow)) {
            for (const [input, value] of Record.toEntries(node.inputs)) {
              const sent = Record.get(api, renamed(id)).pipe(
                Option.flatMap((back) => Record.get(back.inputs, input)),
                Option.getOrUndefined
              )
              assert.deepStrictEqual(sent, isLink(value) ? [renamed(value[0]), value[1]] : givenBack(value, sent))
            }
          }
          assert.deepStrictEqual(yield* EditorWorkflow.fromApi(api, specs), exit.value)
        }
      }),
    { arbitrary: { runs: 1000 }, timeout: 60_000 }
  )

  // Planted bug: `/` was left as it is, so `//` began a comment the editor cut from the prompt.
  it.effect.prop(
    "holds any dynamic prompt so that the editor sends it as it is, or says it cannot",
    { characters: PromptText },
    ({ characters }) =>
      Effect.gen(function* () {
        const text = Array.join(characters, "")
        const specs = yield* nodeSpecs
        const workflow = {
          "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "base.safetensors" } },
          "2": { class_type: "CLIPTextEncode", inputs: { text, clip: ["1", 1] } }
        }
        const back = yield* Effect.result(
          EditorWorkflow.fromApi(workflow, specs).pipe(
            Effect.flatMap((editor) => EditorWorkflow.toApi(editor, specs)),
            Effect.map((api) => Option.flatMap(Record.get(api, "2"), (node) => Record.get(node.inputs, "text")))
          )
        )
        // What no saved prompt can make the editor send: a backslash that no
        // backslash before it pairs with, before `{` or at the end.
        const unsendable = /(?:^|[^\\])(?:\\\\)*\\(?:\{|$)/u.test(text)
        assert.deepStrictEqual(Result.isSuccess(back), !unsendable)
        if (Result.isSuccess(back)) {
          assert.deepStrictEqual(back.success, Option.some(text))
        }
      }),
    { arbitrary: { runs: 1000 } }
  )
})

// Every unary procedure. The streams are left out: a generated Run would wait
// for its prompt, and QueueStatus never ends.
const unary = Array.filter(procedures(ComfyRpcs.ComfyRpcs), (procedure) => !procedure.stream)

// A workflow path's checks are filters, which a generator cannot build from,
// so the procedures that take one get paths made of these parts.
const workflowPath = Arbitrary.map(
  Arbitrary.schema(Schema.NonEmptyArray(Schema.Literals(["portraits", "fox", "a b", "\u00fc", "x.json"]))),
  (parts) => ComfySchema.WorkflowPath.make(`${Array.join(parts, "/")}.json`)
)
const overwrite = Arbitrary.schema(Schema.Boolean)
const payloads: Readonly<Record<string, Arbitrary.Arbitrary<unknown>>> = {
  GetWorkflow: Arbitrary.all({ path: workflowPath }),
  DeleteWorkflow: Arbitrary.all({ path: workflowPath }),
  MoveWorkflow: Arbitrary.all({ from: workflowPath, to: workflowPath, overwrite }),
  SaveWorkflow: Arbitrary.all({
    path: workflowPath,
    workflow: Arbitrary.schema(EditorWorkflow.EditorWorkflow),
    overwrite
  })
}

layer(Env, { buildPerTest: true })("ComfyRpcs", (rpcs) => {
  for (const procedure of unary) {
    // It found that a name with a lone surrogate, such as a model folder,
    // made the URL encoding throw: GetObjectInfo, ListModels and
    // DescribeTemplate died. Encoding with encodeURIComponent again fails it.
    rpcs.effect.prop(
      `${procedure.tag} answers any payload it accepts with a value or a declared error`,
      { payload: payloads[procedure.tag] ?? procedure.payload },
      ({ payload }) =>
        Effect.gen(function* () {
          const call = erase(yield* client)
          const declared = Schema.is(procedure.error)
          const exit = yield* Effect.exit(
            callStream(call, procedure.tag, payload).pipe(
              Stream.runDrain,
              Effect.catch((error) => (declared(error) ? Effect.void : Effect.die(error)))
            )
          )
          assert.isFalse(Exit.hasDies(exit), `${procedure.tag} died or failed with an error it does not declare`)
        }).pipe(Effect.scoped),
      { arbitrary: { runs: 20 } }
    )
  }
})
