/**
 * Every template of ComfyUI's gallery that the library converts, read as a
 * template and run with new seeds.
 *
 * The recorded server has no model or input files, so each template is read
 * against node classes that also offer the files it names, as a server that
 * has them would.
 *
 * The report, `__snapshots__/templates-<version>.txt`, has a line per
 * template: the problems `Template.make` finds, or the inputs that hold a
 * value but are no parameter and the inputs `randomizeSeeds` draws anew, each
 * as `Class.input`. A change to how templates are read shows up as a change
 * to that file, template by template; `vitest -u` writes the new report.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Layer, Option, Order, Random, Record, Result, Schema } from "effect"
import { EditorWorkflow, NodeSpec, Template } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Finite]))
const isChoice = Schema.is(NodeSpec.Choice)

// Each `Class.input` once, sorted.
const listed = (names: ReadonlyArray<string>): string => Array.join(Array.dedupe(Array.sort(names, Order.String)), ", ")

// The node classes `workflow` uses, each combo also offering the values the
// workflow gives it: the model and image files the recorded server does not
// have.
const offering = (
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  workflow: Template.Template["workflow"]
): Record<string, NodeSpec.NodeSpec> => {
  const nodes = Record.values(workflow)
  return Record.fromEntries(
    Array.filterMap(Array.dedupe(Array.map(nodes, (node) => node.class_type)), (classType) =>
      Result.map(
        Result.fromOption(Record.get(specs, classType), () => undefined),
        (spec) =>
          [
            classType,
            {
              ...spec,
              inputs: Array.map(spec.inputs, (slot) => {
                if (!NodeSpec.InputSpec.guards.Combo(slot.spec)) {
                  return slot
                }
                const given = Array.filterMap(nodes, (node) =>
                  node.class_type === classType
                    ? Result.fromOption(
                        Option.filter(Record.get(node.inputs, slot.name), (value) => isChoice(value)),
                        () => undefined
                      )
                    : Result.failVoid
                )
                return { ...slot, spec: { ...slot.spec, options: Array.union(slot.spec.options, given) } }
              })
            }
          ] as const
      )
    )
  )
}

// The slots a node has with these inputs: its class's own, and those of the
// option each DynamicCombo among them holds.
const slotsOf = (
  slots: ReadonlyArray<NodeSpec.InputSlot>,
  inputs: Readonly<Record<string, unknown>>
): ReadonlyArray<NodeSpec.InputSlot> =>
  Array.flatMap(slots, (slot) => [
    slot,
    ...slotsOf(NodeSpec.optionInputs(slot, Option.getOrUndefined(Record.get(inputs, slot.name))), inputs)
  ])

// The inputs `template` holds a value for but cannot set: neither a link nor
// a parameter, nor a DynamicCombo, which chooses which other inputs its node
// has.
const unsettable = (
  template: Template.Template,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): ReadonlyArray<string> =>
  Array.flatMap(Record.toEntries(template.workflow), ([node, apiNode]) => {
    const slots = Option.match(Record.get(specs, apiNode.class_type), {
      onNone: () => [],
      onSome: (spec) => slotsOf(spec.inputs, apiNode.inputs)
    })
    return Array.filterMap(Record.toEntries(apiNode.inputs), ([input, value]) => {
      const choosing = Array.some(
        slots,
        (slot) => slot.name === input && NodeSpec.InputSpec.guards.Dynamic(slot.spec) && slot.spec.options !== undefined
      )
      const settable = Array.some(template.parameters, (parameter) => parameter.address === `${node}.${input}`)
      return isLink(value) || choosing || settable ? Result.failVoid : Result.succeed(`${apiNode.class_type}.${input}`)
    })
  })

// The inputs whose value differs between two workflows with the same nodes.
const changed = (before: Template.Template["workflow"], after: Template.Template["workflow"]): ReadonlyArray<string> =>
  Array.flatMap(Record.toEntries(after), ([node, apiNode]) =>
    Array.filterMap(Record.toEntries(apiNode.inputs), ([input, value]) => {
      const old = Option.flatMap(Record.get(before, node), (was) => Record.get(was.inputs, input))
      return Option.exists(old, (was) => Equal.equals(was, value))
        ? Result.failVoid
        : Result.succeed(`${apiNode.class_type}.${input}`)
    })
  )

// A problem in a few words: its kind, and the node or input it is about.
const brief: (problem: Template.Problem) => string = Template.Problem.match({
  EditorFormat: () => "EditorFormat",
  BadSettings: () => "BadSettings",
  MalformedNode: ({ node }) => `MalformedNode ${node}`,
  UnknownNodeClass: ({ classType }) => `UnknownNodeClass ${classType}`,
  UnknownInput: ({ classType, input }) => `UnknownInput ${classType}.${input}`,
  NoOutputNode: () => "NoOutputNode",
  MalformedLink: ({ input, node }) => `MalformedLink ${node}.${input}`,
  MissingSource: ({ input, node }) => `MissingSource ${node}.${input}`,
  MissingOutput: ({ input, node }) => `MissingOutput ${node}.${input}`,
  MissingInput: ({ classType, input }) => `MissingInput ${classType}.${input}`,
  Loop: ({ nodes }) => `Loop ${Array.join(nodes, " ")}`,
  UnknownName: ({ name }) => `UnknownName ${name}`,
  AmbiguousName: ({ name }) => `AmbiguousName ${name}`,
  NotSettable: ({ address }) => `NotSettable ${address}`,
  BadValue: ({ address }) => `BadValue ${address}`,
  UnknownChoice: ({ address }) => `UnknownChoice ${address}`,
  Conflict: ({ address }) => `Conflict ${address}`,
  MissingValue: ({ address }) => `MissingValue ${address}`,
  NotUploadable: ({ address }) => `NotUploadable ${address}`,
  UnknownOutput: ({ name }) => `UnknownOutput ${name}`
})

const statuses = ["read", "refused", "not converted"] as const

// One line of the report: a template, and what reading and running it gave.
const line = Effect.fnUntraced(function* (
  template: Recording.Template,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<readonly [status: (typeof statuses)[number], text: string | undefined], Template.TemplateInvalid> {
  const converted = yield* Effect.result(
    Effect.flatMap(EditorWorkflow.decode(template.workflow), (editor) => EditorWorkflow.toApi(editor, specs))
  )
  // The gallery report says why the library does not convert it.
  if (Result.isFailure(converted)) {
    return ["not converted", undefined]
  }
  const own = offering(specs, converted.success)
  const read = yield* Effect.result(Template.make(converted.success, own))
  if (Result.isFailure(read)) {
    return [
      "refused",
      `${template.name}: refused: ${listed(Array.map(read.failure.problems, (problem) => brief(problem)))}`
    ]
  }
  const made = read.success
  // Applying no values gives the workflow back as it is.
  assert.deepStrictEqual(yield* Template.apply(made, {}), made.workflow, template.name)
  const drawn = yield* Template.apply(made, {}, { randomizeSeeds: true }).pipe(Random.withSeed(template.name))
  const seeds = changed(made.workflow, drawn)
  const fixed = unsettable(made, own)
  return [
    "read",
    Array.join(
      [
        `${template.name}: seeds ${Array.isReadonlyArrayNonEmpty(seeds) ? listed(seeds) : "none"}`,
        ...(Array.isReadonlyArrayNonEmpty(fixed) ? [`not settable ${listed(fixed)}`] : [])
      ],
      "; "
    )
  ]
})

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version} templates`, (it) => {
    it.effect(
      "reads every converted template, and reports what it cannot set and which seeds it draws",
      ({ expect }) =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const objectInfo = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
          const specs = NodeSpec.fromObjectInfo(objectInfo)
          const templates = yield* recording.templates
          const lines = yield* Effect.forEach(templates, (template) => line(template, specs))
          const counts = Array.map(statuses, (status) => `${status}: ${Array.countBy(lines, ([s]) => s === status)}`)
          const report = Array.join(
            [
              `ComfyUI ${version}: ${templates.length} templates`,
              ...counts,
              "",
              ...Array.filterMap(lines, ([, text]) => Result.fromNullishOr(text, () => undefined)),
              ""
            ],
            "\n"
          )
          yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/templates-${version}.txt`))
        }),
      { timeout: 120_000 }
    )
  })
}
