/**
 * Every template of ComfyUI's gallery that the library converts, read as a
 * template and run with new seeds.
 *
 * The recorded server has no model or input files and no GPU, so each
 * template is read against node classes that also offer what it names of
 * those: files, and attention backends that need a GPU. Any other choice the
 * server lacks refuses the template, as a server with them would refuse it.
 *
 * The report, `__snapshots__/templates-<version>.txt`, has a line per
 * template: the problems `Template.make` finds, or the inputs that hold a
 * value but are no parameter and the inputs `randomizeSeeds` draws anew, each
 * as `Class.input`. A change to how templates are read shows up as a change
 * to that file, template by template; `vitest -u` writes the new report.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Layer, Option, Order, Predicate, Random, Record, Result, Schema, String } from "effect"
import { EditorWorkflow, NodeSpec, Template } from "../../src/workflow/index.ts"
import * as ApiGraph from "../../src/workflow/internal/apiGraph.ts"
import * as Recording from "./Recording.ts"

// Each `Class.input` once, sorted.
const listed = (names: ReadonlyArray<string>): string => Array.join(Array.dedupe(Array.sort(names, Order.String)), ", ")

// What a template names that the recorded server lacks: a file, whose name
// has an extension (`SD1.5/model.safetensors`), or an attention backend that
// needs a GPU (`comfy kitchen attention`).
const lacked = (classType: string, input: string, value: unknown): value is string =>
  Predicate.isString(value) &&
  (/\.\w+$/u.test(value) || (classType === "ModelAttentionBackend" && input === "attention"))

// A combo as object_info defines it: `[[...choices], options]` in older
// nodes, `["COMBO", { options: [...choices] }]` in newer ones.
const decodeListed = Schema.decodeUnknownOption(
  Schema.TupleWithRest(Schema.Tuple([Schema.Array(NodeSpec.Choice)]), [Schema.Unknown])
)
const decodeCombo = Schema.decodeUnknownOption(
  Schema.Tuple([
    Schema.Literal("COMBO"),
    Schema.StructWithRest(Schema.Struct({ options: Schema.Array(NodeSpec.Choice) }), [
      Schema.Record(Schema.String, Schema.Unknown)
    ])
  ])
)

const RawFields = Schema.Record(Schema.String, Schema.Unknown)

const decodeDynamicCombo = Schema.decodeUnknownOption(
  Schema.TupleWithRest(
    Schema.Tuple([
      Schema.Literal("COMFY_DYNAMICCOMBO_V3"),
      Schema.StructWithRest(
        Schema.Struct({
          options: Schema.Array(
            Schema.StructWithRest(
              Schema.Struct({
                key: Schema.String,
                inputs: Schema.optional(
                  Schema.NullOr(
                    Schema.StructWithRest(
                      Schema.Struct({
                        required: Schema.optional(Schema.NullOr(RawFields)),
                        optional: Schema.optional(Schema.NullOr(RawFields))
                      }),
                      [Schema.Record(Schema.String, Schema.Unknown)]
                    )
                  )
                )
              }),
              [Schema.Record(Schema.String, Schema.Unknown)]
            )
          )
        }),
        [Schema.Record(Schema.String, Schema.Unknown)]
      )
    ]),
    [Schema.Unknown]
  )
)

const decodeDynamicGroup = Schema.decodeUnknownOption(
  Schema.TupleWithRest(
    Schema.Tuple([
      Schema.Literal("COMFY_DYNAMICGROUP_V3"),
      Schema.StructWithRest(
        Schema.Struct({
          template: Schema.StructWithRest(
            Schema.Struct({
              required: Schema.optional(Schema.NullOr(RawFields)),
              optional: Schema.optional(Schema.NullOr(RawFields))
            }),
            [Schema.Record(Schema.String, Schema.Unknown)]
          )
        }),
        [Schema.Record(Schema.String, Schema.Unknown)]
      )
    ]),
    [Schema.Unknown]
  )
)

const decodeRowIndex = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^(?:0|[1-9]\d*)$/u)).pipe(
    Schema.decodeTo(Schema.FiniteFromString.check(Schema.isInt()))
  )
)

type Strip = (input: string) => Option.Option<string>

const stripCombo = (name: string, input: string): Option.Option<string> =>
  String.startsWith(`${name}.`)(input) ? Option.some(String.slice(name.length + 1)(input)) : Option.none()

const stripGroup = (name: string, input: string): Option.Option<string> =>
  Option.flatMap(stripCombo(name, input), (rest) =>
    Option.flatMap(String.indexOf(".")(rest), (dot) =>
      dot + 1 < rest.length && Option.isSome(decodeRowIndex(String.slice(0, dot)(rest)))
        ? Option.some(String.slice(dot + 1)(rest))
        : Option.none()
    )
  )

const offerFields = (
  raws: Readonly<Record<string, unknown>>,
  strip: Strip,
  lackedFor: (named: (input: string) => boolean) => ReadonlyArray<string>
): Record<string, unknown> =>
  Record.map(raws, (raw, field) =>
    offerField(
      raw,
      field,
      (input) => strip(input),
      (named) => lackedFor(named)
    )
  )

// The definition of a dynamic input's field, also offering lacked values when
// it is a combo or holds nested dynamic combos or groups.
const offerField = (
  raw: unknown,
  field: string,
  strip: Strip,
  lackedFor: (named: (input: string) => boolean) => ReadonlyArray<string>
): unknown => {
  const values = () => lackedFor((input) => Option.contains(strip(input), field))
  const listedChoices = decodeListed(raw)
  if (Option.isSome(listedChoices)) {
    const [choices, ...rest] = listedChoices.value
    return [Array.union(choices, values()), ...rest]
  }
  const combo = decodeCombo(raw)
  if (Option.isSome(combo)) {
    const [type, options] = combo.value
    return [type, { ...options, options: Array.union(options.options, values()) }]
  }
  const dynamicCombo = decodeDynamicCombo(raw)
  if (Option.isSome(dynamicCombo)) {
    const [type, config, ...rest] = dynamicCombo.value
    const childStrip: Strip = (input) => Option.flatMap(strip(input), (after) => stripCombo(field, after))
    return [
      type,
      {
        ...config,
        options: Array.map(config.options, (option) =>
          Predicate.isNullish(option.inputs)
            ? option
            : {
                ...option,
                inputs: {
                  ...option.inputs,
                  ...(Predicate.isNullish(option.inputs.required)
                    ? {}
                    : {
                        required: offerFields(
                          option.inputs.required,
                          (input) => childStrip(input),
                          (named) => lackedFor(named)
                        )
                      }),
                  ...(Predicate.isNullish(option.inputs.optional)
                    ? {}
                    : {
                        optional: offerFields(
                          option.inputs.optional,
                          (input) => childStrip(input),
                          (named) => lackedFor(named)
                        )
                      })
                }
              }
        )
      },
      ...rest
    ]
  }
  const dynamicGroup = decodeDynamicGroup(raw)
  if (Option.isSome(dynamicGroup)) {
    const [type, config, ...rest] = dynamicGroup.value
    const childStrip: Strip = (input) => Option.flatMap(strip(input), (after) => stripGroup(field, after))
    return [
      type,
      {
        ...config,
        template: {
          ...config.template,
          ...(Predicate.isNullish(config.template.required)
            ? {}
            : {
                required: offerFields(
                  config.template.required,
                  (input) => childStrip(input),
                  (named) => lackedFor(named)
                )
              }),
          ...(Predicate.isNullish(config.template.optional)
            ? {}
            : {
                optional: offerFields(
                  config.template.optional,
                  (input) => childStrip(input),
                  (named) => lackedFor(named)
                )
              })
        }
      },
      ...rest
    ]
  }
  return raw
}

// `slot`, each combo in it also offering the values `lackedFor` finds for
// it: the slot's own, or the fields a dynamic input adds, named under it in
// every row (`loras.0.lora_name`) or option (`format.codec`), at any depth.
const offerSlot = (
  slot: NodeSpec.InputSlot,
  lackedFor: (named: (input: string) => boolean) => ReadonlyArray<string>
): NodeSpec.InputSlot => {
  const spec = slot.spec
  if (NodeSpec.InputSpec.guards.Combo(spec)) {
    return {
      ...slot,
      spec: {
        ...spec,
        options: Array.union(
          spec.options,
          lackedFor((input) => input === slot.name)
        )
      }
    }
  }
  if (!NodeSpec.InputSpec.guards.Dynamic(spec)) {
    return slot
  }
  return {
    ...slot,
    spec: {
      ...spec,
      options:
        spec.options === undefined
          ? undefined
          : Array.map(spec.options, (option) => ({
              ...option,
              required: offerFields(
                option.required,
                (input) => stripCombo(slot.name, input),
                (named) => lackedFor(named)
              ),
              optional: offerFields(
                option.optional,
                (input) => stripCombo(slot.name, input),
                (named) => lackedFor(named)
              )
            })),
      group:
        spec.group === undefined
          ? undefined
          : {
              ...spec.group,
              required: offerFields(
                spec.group.required,
                (input) => stripGroup(slot.name, input),
                (named) => lackedFor(named)
              ),
              optional: offerFields(
                spec.group.optional,
                (input) => stripGroup(slot.name, input),
                (named) => lackedFor(named)
              )
            }
    }
  }
}

// The node classes `workflow` uses, each combo also offering what the
// workflow gives it that the recorded server lacks.
const offering = (
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  workflow: Template.Template["workflow"]
): Record<string, NodeSpec.NodeSpec> => {
  const nodes = Record.values(workflow)
  return Record.fromEntries(
    Array.filterMap(Array.dedupe(Array.map(nodes, (node) => node.class_type)), (classType) =>
      Result.map(
        Result.fromOption(Record.get(specs, classType), () => undefined),
        (spec) => {
          const lackedFor = (named: (input: string) => boolean): ReadonlyArray<string> =>
            Array.dedupe(
              Array.flatMap(nodes, (node) =>
                node.class_type === classType
                  ? Array.filterMap(Record.toEntries(node.inputs), ([input, value]) =>
                      named(input) && lacked(classType, input, value) ? Result.succeed(value) : Result.failVoid
                    )
                  : []
              )
            )
          return [
            classType,
            { ...spec, inputs: Array.map(spec.inputs, (slot) => offerSlot(slot, (named) => lackedFor(named))) }
          ] as const
        }
      )
    )
  )
}

const dynamicValueOf = (slot: NodeSpec.InputSlot, inputs: Readonly<Record<string, unknown>>): unknown => {
  const explicit = Option.getOrUndefined(Record.get(inputs, slot.name))
  if (!NodeSpec.InputSpec.guards.Dynamic(slot.spec) || slot.spec.group === undefined) {
    return explicit
  }
  const indices = Array.filterMap(Record.keys(inputs), (key) =>
    Result.fromOption(
      Option.flatMap(stripCombo(slot.name, key), (rest) =>
        Option.flatMap(String.indexOf(".")(rest), (dot) =>
          dot + 1 < rest.length ? decodeRowIndex(String.slice(0, dot)(rest)) : Option.none()
        )
      ),
      () => undefined
    )
  )
  if (!Array.isReadonlyArrayNonEmpty(indices)) {
    return explicit
  }
  const fromRows = Math.max(slot.spec.group.min, Array.max(indices, Order.Number) + 1)
  return Predicate.isNumber(explicit) && Number.isFinite(explicit) ? Math.max(fromRows, Math.trunc(explicit)) : fromRows
}

// The slots a node has with these inputs: its class's own, and those of each
// DynamicCombo's option and each DynamicGroup's rows.
const slotsOf = (
  slots: ReadonlyArray<NodeSpec.InputSlot>,
  inputs: Readonly<Record<string, unknown>>
): ReadonlyArray<NodeSpec.InputSlot> =>
  Array.flatMap(slots, (slot) => [slot, ...slotsOf(NodeSpec.optionInputs(slot, dynamicValueOf(slot, inputs)), inputs)])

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
      return ApiGraph.isLink(value) || choosing || settable
        ? Result.failVoid
        : Result.succeed(`${apiNode.class_type}.${input}`)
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
