/**
 * The text of every problem a check can find, wherever it is found. What finds
 * each is tested with the check: `graph/Problems.test.ts` for a workflow's
 * values and links, `Template.test.ts`, `ComfyPreflight.test.ts` and
 * `editor/Refusals.test.ts` for what only those look at.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, Redacted, Schema, String } from "effect"
import { WorkflowProblem } from "../../src/workflow/index.ts"

const { cases } = WorkflowProblem
const { All, Closest, Many } = WorkflowProblem.Choices.cases

const node = { nodeId: "3", classType: "KSampler" }
const steps = { ...node, input: "steps" }
const model = { ...node, input: "model" }
const loras = { nodeId: "7", classType: "LoadLoras", input: "loras" }
const format = { nodeId: "9", classType: "SaveImageAdvanced", input: "format" }

const outputOf = (outputs: number) =>
  cases.MissingOutput.make({ ...model, source: "4", sourceClass: "Loader", slot: 3, outputs })

const unknownChoice = (choices: WorkflowProblem.Choices, value: string | number = "ddim") =>
  cases.UnknownChoice.make({ ...node, input: "sampler_name", value, choices })

// Keyed by tag, so a new kind of problem does not type-check until its text is pinned here.
const texts: {
  readonly [Tag in WorkflowProblem.WorkflowProblem["_tag"]]: ReadonlyArray<
    readonly [problem: Extract<WorkflowProblem.WorkflowProblem, { readonly _tag: Tag }>, text: string]
  >
} = {
  UnknownNodeClass: [
    [
      cases.UnknownNodeClass.make({ nodeId: "10", classType: "UpscaleModelLoader" }),
      "Node 10 is a UpscaleModelLoader, which the server does not have. Install the custom node that provides it, or remove node 10. If it is installed, ComfyUI's log says why it does not work, or the classes that comfy codegen wrote are older than it."
    ],
    [
      cases.UnknownNodeClass.make({ nodeId: "3", classType: "KSamplr", closest: ["KSampler"] }),
      'Node 3 is a KSamplr, which the server does not have. Did you mean "KSampler"?'
    ]
  ],
  NoOutputNode: [
    [
      cases.NoOutputNode.make({}),
      "The workflow has no output node, one that saves or shows a result (such as SaveImage or PreviewImage), so ComfyUI would run nothing and refuses it. Add one, linked to the result to keep."
    ]
  ],
  Loop: [
    [
      cases.Loop.make({ nodes: ["2", "3"] }),
      "Nodes 2, 3 feed each other in a loop, which ComfyUI cannot run. Remove one of the links."
    ],
    [
      cases.Loop.make({ nodes: ["2"] }),
      "Node 2 feeds itself in a loop, which ComfyUI cannot run. Remove one of the links."
    ]
  ],
  MalformedLink: [
    [
      cases.MalformedLink.make(model),
      'Node 3 (KSampler)\'s model holds a list that is not a link, and ComfyUI reads it as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0]. A list value is sent as { "__value__": [...] }, but for one text and one number, which ComfyUI reads as a link even there: write that number as text.'
    ]
  ],
  MissingSource: [
    [
      cases.MissingSource.make({ ...model, source: "40" }),
      "Node 3 (KSampler)'s model is linked to node 40, which the workflow does not have. Link it to a node that is there."
    ]
  ],
  MissingOutput: [
    [
      outputOf(3),
      "Node 3 (KSampler)'s model is linked to output 3 of node 4 (Loader), which has outputs 0 to 2. Link it to an output that is there."
    ],
    [
      outputOf(1),
      "Node 3 (KSampler)'s model is linked to output 3 of node 4 (Loader), which has only output 0. Link it to an output that is there."
    ],
    [
      outputOf(0),
      "Node 3 (KSampler)'s model is linked to output 3 of node 4 (Loader), which has no outputs. Link it to an output that is there."
    ]
  ],
  TypeMismatch: [
    [
      cases.TypeMismatch.make({
        ...model,
        source: "4",
        sourceClass: "Loader",
        slot: 1,
        received: "CLIP",
        expected: "MODEL"
      }),
      "Node 3 (KSampler)'s model takes MODEL, but is linked to output 1 of node 4 (Loader), which gives CLIP. Link it to an output of a type it takes."
    ]
  ],
  MissingInput: [
    [
      cases.MissingInput.make(model),
      "Node 3 (KSampler) requires model, which it neither links nor gives a value. Link it to another node's output or give it a value. If only the editor fills it, as with a 3D viewer's state, export the workflow from there with File > Export (API)."
    ]
  ],
  UnknownInput: [
    [
      cases.UnknownInput.make({ ...node, input: "seeds" }),
      'Node 3 (KSampler) sets "seeds", which it does not take. Remove it, or update the node to the version that has it.'
    ],
    [
      cases.UnknownInput.make({ ...node, input: "seeds", closest: ["seed"] }),
      'Node 3 (KSampler) sets "seeds", which it does not take. Did you mean "seed"?'
    ]
  ],
  WrongKind: [
    [
      cases.WrongKind.make({ ...steps, type: "INT", value: "20" }),
      'Node 3 (KSampler)\'s steps is "20", but takes a whole number (INT). Give it one in decimal digits, not as text.'
    ],
    [
      cases.WrongKind.make({ ...steps, type: "FLOAT", value: Number.NaN }),
      "Node 3 (KSampler)'s steps is NaN, but takes a number (FLOAT). Give it that."
    ],
    [
      cases.WrongKind.make({ ...steps, type: "STRING", value: ["auto", 512] }),
      'Node 3 (KSampler)\'s steps is ["auto",512], but takes text (STRING). Give it that.'
    ],
    [
      cases.WrongKind.make({ ...steps, type: "BOOLEAN", value: "yes" }),
      'Node 3 (KSampler)\'s steps is "yes", but takes true or false (BOOLEAN). Give it that.'
    ],
    [
      cases.WrongKind.make({ ...steps, type: "COMBO", value: { pick: "area" } }),
      'Node 3 (KSampler)\'s steps is {"pick":"area"}, but takes one of its choices (COMBO). Give it that.'
    ],
    [
      cases.WrongKind.make({ ...format, type: "COMFY_DYNAMICCOMBO_V3", value: ["1", 0] }),
      "Node 9 (SaveImageAdvanced)'s format is a link to node 1, but takes the key of one of its options (COMFY_DYNAMICCOMBO_V3). Give it that."
    ]
  ],
  NotInteger: [
    [
      cases.NotInteger.make({ ...steps, value: 20.5 }),
      "Node 3 (KSampler)'s steps is 20.5, but takes a whole number: ComfyUI would cut it to 20. Give it a whole number."
    ]
  ],
  BelowMin: [
    [
      cases.BelowMin.make({ ...steps, value: 0, min: 1 }),
      "Node 3 (KSampler)'s steps is 0, below its minimum of 1. Give it 1 or more."
    ]
  ],
  AboveMax: [
    [
      cases.AboveMax.make({ ...steps, value: 10001, max: 10000 }),
      "Node 3 (KSampler)'s steps is 10001, above its maximum of 10000. Give it 10000 or less."
    ]
  ],
  UnknownChoice: [
    [
      unknownChoice(Closest.make({ choices: ["ddim_a", "ddim_b"] })),
      'Node 3 (KSampler)\'s sampler_name is "ddim", which is not one of its choices. Did you mean "ddim_a" or "ddim_b"?'
    ],
    [
      cases.UnknownChoice.make({
        ...node,
        input: "sampler_name",
        name: "sampler",
        value: 7,
        choices: Many.make({ count: 240 })
      }),
      'Node 3 (KSampler)\'s sampler_name ("sampler") is 7, which is not one of its choices. None of its 240 choices is near it.'
    ]
  ],
  UnknownOption: [
    [
      cases.UnknownOption.make({ ...format, value: "gif", choices: All.make({ choices: ["png", "jpg"] }) }),
      'Node 9 (SaveImageAdvanced)\'s format is "gif", which is not one of its options. Use one of "png" or "jpg".'
    ]
  ],
  TooFewCopies: [
    [
      cases.TooFewCopies.make({ ...node, input: "images", min: 2, missing: ["images.image1"] }),
      "Node 3 (KSampler)'s images takes at least 2 inputs, and images.image1 is missing. Link or set it."
    ],
    [
      cases.TooFewCopies.make({ ...node, input: "images", min: 2, missing: ["images.image0", "images.image1"] }),
      "Node 3 (KSampler)'s images takes at least 2 inputs, and images.image0 and images.image1 are missing. Link or set them."
    ]
  ],
  TooFewRows: [
    [
      cases.TooFewRows.make({ ...loras, rows: 1, min: 2 }),
      "Node 7 (LoadLoras)'s loras has 1 row, but takes at least 2. Add a row."
    ],
    [
      cases.TooFewRows.make({ ...loras, rows: 0, min: 2 }),
      "Node 7 (LoadLoras)'s loras has 0 rows, but takes at least 2. Add rows."
    ]
  ],
  TooManyRows: [
    [
      cases.TooManyRows.make({ ...loras, row: 9, max: 4 }),
      "Node 7 (LoadLoras)'s loras has a row numbered 9, but takes at most 4 rows, numbered 0 to 3. Remove the rows past 3."
    ]
  ],
  UnknownRowInput: [
    [
      cases.UnknownRowInput.make({
        ...loras,
        input: "loras.0.name",
        group: "loras",
        fields: ["lora_name", "strength"]
      }),
      "Node 7 (LoadLoras) sets loras.0.name, which names no field of a row of loras: a row's fields are loras.<row>.<field>, with <row> a number from 0 written without leading zeros and <field> one of lora_name or strength."
    ],
    [
      cases.UnknownRowInput.make({ ...loras, input: "loras.00.strength", group: "loras", fields: ["strength"] }),
      "Node 7 (LoadLoras) sets loras.00.strength, which names no field of a row of loras: a row's fields are loras.<row>.<field>, with <row> a number from 0 written without leading zeros and <field> strength."
    ]
  ],
  MissingModel: [
    [
      cases.MissingModel.make({
        ...model,
        file: "sd_xl.safetensors",
        choices: Closest.make({ choices: ["sd_xl_1.0.safetensors"] }),
        folder: "checkpoints"
      }),
      'Node 3 (KSampler)\'s model is "sd_xl.safetensors", a model file the server does not have in its checkpoints folder. Did you mean "sd_xl_1.0.safetensors"?'
    ],
    [
      cases.MissingModel.make({
        ...model,
        file: "zzz.ckpt",
        choices: All.make({ choices: ["a.ckpt"] }),
        folder: "loras"
      }),
      "Node 3 (KSampler)'s model is \"zzz.ckpt\", a model file the server does not have in its loras folder. Put the file in the server's loras folder, or use one it has."
    ],
    [
      cases.MissingModel.make({ ...model, file: "zzz.ckpt", choices: Many.make({ count: 11 }) }),
      "Node 3 (KSampler)'s model is \"zzz.ckpt\", a model file the server does not have. Put the file in the server's model folder, or use one it has."
    ]
  ],
  MissingInputFile: [
    [
      cases.MissingInputFile.make({
        ...node,
        input: "image",
        file: "cats.png",
        choices: Closest.make({ choices: ["cat.png"] })
      }),
      'Node 3 (KSampler)\'s image is "cats.png", which is not in the server\'s input folder. Did you mean "cat.png"? Upload the file (UploadImage) before queueing the workflow.'
    ],
    [
      cases.MissingInputFile.make({ ...node, input: "image", file: "cats.png", choices: All.make({ choices: [] }) }),
      "Node 3 (KSampler)'s image is \"cats.png\", which is not in the server's input folder. Upload the file (UploadImage) before queueing the workflow."
    ]
  ],
  BadSettings: [
    [
      cases.BadSettings.make({ message: "Expected string" }),
      "The workflow's effect-comfy settings cannot be read: Expected string. Fix them, or remove them to use the defaults."
    ]
  ],
  UnknownName: [
    [
      cases.UnknownName.make({ name: "Positive.txt", closest: ["Positive.text"] }),
      '"Positive.txt" names no input of this workflow. Did you mean "Positive.text"?'
    ],
    [
      cases.UnknownName.make({ name: "zzz" }),
      '"zzz" names no input of this workflow. List the parameters to see the names it takes.'
    ]
  ],
  AmbiguousName: [
    [
      cases.AmbiguousName.make({ name: "Negative.text", candidates: ["6.text", "7.text"] }),
      '"Negative.text" could mean 6.text or 7.text. Use one of those instead.'
    ]
  ],
  UnknownOutput: [
    [
      cases.UnknownOutput.make({ name: "Preview" }),
      '"Preview" names no output node of this workflow. Use the title or id of one of its output nodes.'
    ]
  ],
  NotSettable: [
    [
      cases.NotSettable.make({ ...model, name: "Sampler.model", reason: "it is connected to node 4" }),
      'Node 3 (KSampler)\'s model ("Sampler.model") cannot be set: it is connected to node 4. Set an input that takes a value instead.'
    ]
  ],
  BadValue: [
    [
      cases.BadValue.make({ ...steps, message: "Expected a list" }),
      "Node 3 (KSampler)'s steps: Expected a list. Give it a value the input takes."
    ]
  ],
  Conflict: [
    [
      cases.Conflict.make({ ...steps, names: ["steps", "count"] }),
      "Node 3 (KSampler)'s steps is set more than once, by steps and count. Keep one of them."
    ]
  ],
  MissingValue: [
    [
      cases.MissingValue.make(steps),
      "Node 3 (KSampler)'s steps is required and has no value. Give it one by its address, 3.steps, or by a name."
    ]
  ],
  NotUploadable: [
    [
      cases.NotUploadable.make({ ...steps, name: "count" }),
      'Node 3 (KSampler)\'s steps ("count") does not take an uploaded file. Upload to an image input, or give this one a value.'
    ]
  ],
  Malformed: [[cases.Malformed.make({ message: "What `decode` says is wrong." }), "What `decode` says is wrong."]],
  GroupNodes: [
    [
      cases.GroupNodes.make({}),
      "This workflow uses legacy group nodes. Open it in ComfyUI and save it again to turn them into subgraphs."
    ]
  ],
  WidgetsMismatch: [
    [
      cases.WidgetsMismatch.make({ ...node, expected: 3, actual: 2 }),
      "Node 3 (KSampler) saved 2 widget values where its class has 3. Open it in ComfyUI and save it again."
    ]
  ],
  QueueTimeValue: [
    [
      cases.QueueTimeValue.make({ ...steps, reason: "the editor fills it in when it queues" }),
      "Node 3 (KSampler)'s steps: the editor fills it in when it queues."
    ]
  ],
  Unresolved: [
    [
      cases.Unresolved.make({ ...model, reason: 'no SetNode is named "missing"' }),
      'Node 3 (KSampler)\'s model: no SetNode is named "missing". Reconnect it in ComfyUI and save the workflow again.'
    ]
  ],
  EditorOnlyClass: [
    [
      cases.EditorOnlyClass.make({ nodeId: "3", classType: "Reroute" }),
      "Node 3 is a Reroute, the name of an editor-only class that replaces the server's in the editor and is never queued, so the editor cannot hold it."
    ]
  ],
  Unplaceable: [
    [
      cases.Unplaceable.make({ ...model, reason: "it is a socket in the editor, which takes a link, not a value" }),
      "Node 3 (KSampler)'s model: it is a socket in the editor, which takes a link, not a value."
    ]
  ]
}

describe("WorkflowProblem.describe", () => {
  it.each(
    Array.flatMap(Record.toEntries(texts), ([tag, rows]) =>
      Array.map(rows, ([problem, text]) => [tag, problem, text] as const)
    )
  )("says what is wrong and how to fix it: %s", (_, problem, text) => {
    assert.strictEqual(WorkflowProblem.describe(problem), text)
  })

  it.each<readonly [what: string, choices: WorkflowProblem.Choices, offered: string]>([
    [
      "a few choices",
      All.make({ choices: ["euler", "euler_ancestral", "dpmpp_2m"] }),
      'Use one of "euler", "euler_ancestral" or "dpmpp_2m".'
    ],
    ["the only choice", All.make({ choices: ["euler"] }), 'Its only choice is "euler".'],
    [
      "none, where there are none",
      All.make({ choices: [] }),
      "It has no choices: when they are files, such as models, the server has none."
    ],
    ["none of many, but how many there are", Many.make({ count: 240 }), "None of its 240 choices is near it."]
  ])("offers %s", (_, choices, offered) => {
    assert.strictEqual(
      WorkflowProblem.describe(unknownChoice(choices)),
      `Node 3 (KSampler)'s sampler_name is "ddim", which is not one of its choices. ${offered}`
    )
  })

  it.each<readonly [what: string, value: string | number, repeated: string]>([
    ["escaped", 'say "hi"\n\\\u0001', '"say \\"hi\\"\\n\\\\\\u0001"'],
    // The two quotes count.
    ["cut when it is long", String.repeat("a", 500), `"${String.repeat("a", 199)}... (502 characters)`],
    ["bare when it is a number", 7, "7"]
  ])("repeats a value %s", (_, value, repeated) => {
    assert.include(
      WorkflowProblem.describe(unknownChoice(Many.make({ count: 11 }), value)),
      `sampler_name is ${repeated}, which`
    )
  })
})

it.effect.each<readonly [what: string, value: unknown, sent: unknown]>([
  ["a number that is none", Number.NaN, null],
  ["an endless one", Number.POSITIVE_INFINITY, null],
  ["a secret", Redacted.make("key"), "<redacted>"],
  ["what holds nothing by a name", { pick: undefined }, {}]
])("WorkflowProblem sends %s, which JSON has none of, as JSON.stringify writes it", ([, value, sent]) =>
  Effect.gen(function* () {
    const json = Schema.toCodecJson(WorkflowProblem.WorkflowProblem)
    const encoded = yield* Schema.encodeEffect(json)(cases.WrongKind.make({ ...steps, type: "INT", value }))
    assert.deepStrictEqual<unknown>(encoded, { _tag: "WrongKind", ...steps, type: "INT", value: sent })
    assert.deepStrictEqual(
      yield* Schema.decodeEffect(json)(encoded),
      cases.WrongKind.make({ ...steps, type: "INT", value: sent })
    )
  })
)
