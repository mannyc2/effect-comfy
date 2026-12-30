# Workflows: templates, a typed builder and saved workflows

This is the design of three layers, all built now except where it says otherwise ("Before this
work" says what there was to start from):

1. **Templates:** take a workflow someone already made, set some of its inputs, run it.
2. **A typed builder:** write a new workflow in TypeScript, with types generated from a server's
   `/object_info` (`comfy codegen`), or write one made in the editor as such code (`comfy to-ts`).
3. **Saved workflows:** list, read and write the workflows ComfyUI keeps in its user data, and
   run them, which needs a converter from the editor's format to the API format.

The ComfyUI facts below were checked against ComfyUI 0.46.0 (`server.py`, `execution.py`,
`app/user_manager.py`, `comfy_api/latest/_io.py`) and ComfyUI_frontend `main` (late November
2026: `packages/graph-model/src/workflowSchema.ts`, `src/utils/executionUtil.ts`,
`src/lib/litegraph/src/subgraph/ExecutableNodeDTO.ts`). Points marked **(inferred)** are a
reading of the code, not something it states.

## Before this work

- `ComfyRpcs.Workflow` is `Schema.Record(Schema.String, Schema.Unknown)`: an API-format workflow,
  passed through untouched. ComfyUI validates it.
- `Run` and `QueuePrompt` take `{ workflow, front?, promptId?, previews? }`. `Run` streams
  `RunEvent`s and ends with `Succeeded`, whose `outputs` are keyed by node id.
- `comfy run workflow.json [--front] [--out dir]` reads the file with
  `Argument.FileSchema(..., ComfyRpcs.Workflow)` and sends it as is. There is no way to change an
  input, so every variation needs its own exported file.
- An editor-format file (what File → Save writes) also decodes as a `Record`. ComfyUI fails on it
  before it validates anything, and answers a bare 500.
- `GetObjectInfo` returns `NodeDefinition`s, but `NodeDefinition` keeps each input spec as
  `unknown` and leaves out `input_order`, `python_module` and `output_is_list`.
- `UploadImage` exists, so a run can upload its own input images.

## What ComfyUI gives us

### The API format (`POST /api/prompt`)

```json
{
  "3": {
    "class_type": "KSampler",
    "inputs": { "seed": 42, "steps": 20, "model": ["4", 0], "positive": ["6", 0] },
    "_meta": { "title": "KSampler" }
  }
}
```

- Node ids are strings (the object keys). A link is `[nodeId, outputIndex]`; any list is read as
  a link, so a literal list value must be wrapped as `{ "__value__": [...] }`.
- `_meta.title` is optional and only used in error messages. Execution ignores it.
- A prompt needs at least one output node (`output_node: true`), or it fails with
  `prompt_no_outputs`.
- Validation coerces widget values with `int()`, `float()`, `str()` and `bool()`, checks `min` and
  `max`, and checks combo values against the list. It walks the inputs the node class declares,
  so an input name the class doesn't have is ignored without an error. hordelib's docs call this
  out ("a typo like `denosie=` would ship"), and it is the main reason to validate templates
  ourselves.
- When some outputs fail validation and others pass, the prompt still queues, and the answer's
  `node_errors` lists the failures. When all fail, the answer is a 400 with `node_errors` per
  node (`value_not_in_list`, `value_bigger_than_max`, `required_input_missing`, ...).
- `partial_execution_targets` (a list of output node ids) runs only those outputs.
- `extra_data.extra_pnginfo.workflow` is how the editor's graph ends up in output PNGs. Save nodes
  write both a `workflow` text chunk (editor format) and a `prompt` chunk (API format). `RunTemplate`
  sends it ("Setting values and running" below).

### Node definitions (`GET /api/object_info`, `GET /api/object_info/{class}`)

Each class has `input.{required, optional, hidden}`, `input_order`, `output`, `output_name`,
`output_is_list`, `output_node`, `python_module`, `category`, `display_name`, `description` and a
few flags. Nodes written against the V3 API send the same shape with `null` for unset fields, so
our schema must allow `null` and missing keys alike. ComfyUI copies most of these from a V1 class
without a look, so a custom node's `DESCRIPTION = ("text",)` arrives as a list. A field that is not
of its type is read as not given, and an `output` that is no list as none: one such class must not
make the answer for all of them unreadable. An unknown class gives `{}` with status 200, not a 404.

An input spec is `[TYPE]` or `[TYPE, options]`:

| Type                                 | Options that matter                                                                 |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| `INT`                                | `default`, `min`, `max`, `step`, `control_after_generate`                           |
| `FLOAT`                              | `default`, `min`, `max`, `step`, `round`                                            |
| `STRING`                             | `default`, `multiline`, `dynamicPrompts`                                            |
| `BOOLEAN`                            | `default`                                                                           |
| `["a", "b", ...]` (old combo form)   | `default`, `image_upload`, `control_after_generate`                                 |
| `COMBO` (V3 form)                    | `options: [...]`, `multiselect`, `control_after_generate`, `image_upload`, `remote` |
| `MODEL`, `IMAGE`, `CLIP`, ...        | a link from another node's output of that type                                      |
| `IMAGE,MASK`                         | a link from either type                                                             |
| `*`                                  | a link from any type                                                                |
| `ARRAY`, `BOUNDING_BOXES`, `COLORS`  | a link, or a list in its place, which ComfyUI hands to the node unchecked           |
| `COMFY_MATCHTYPE_V3`                 | a link of the types `template.allowed_types` lists; its outputs are `*`             |
| `COMFY_DYNAMICCOMBO_V3`              | `options`: each a `key` and the `inputs` it adds, named `combo.input`               |
| `COMFY_DYNAMICGROUP_V3`              | `template`: the fields of each row, named `group.0.field`; `min` and `max` rows     |
| `COMFY_AUTOGROW_V3`                  | `template`: one `input` copied under `names` or `prefix` + index; `min` required    |
| other `_V3` (`COMFY_DYNAMICSLOT_V3`) | dynamic inputs, expanded into dotted names such as `slot.field`                     |

Any input can also carry `forceInput` (it is a socket, never a widget), `tooltip` and
`display_name`. `widgetType` names the widget the editor draws when it is not the type's own: the
`FLOAT` widget for a `FLOAT,INT`, or one of the editor's own for a `STRING` (`PAINTER`,
`CAMERA_ANGLE_VIEW`), which still sends a string. An input
shown as the widget of another type keeps the types it links to in `socketType`. `socketless` means a widget with no socket. The
editor draws its own widgets for types such as `COLOR`, `CURVE` or `BOUNDING_BOX`, which look like
link types, so their `default` is the widget's. Hidden inputs are strings in V1
(`"prompt": "PROMPT"`) and one-element arrays in V3.

There is no version, hash or ETag on `/object_info`. `/system_stats` gives `comfyui_version`,
but custom nodes change definitions without changing it. Combo lists also include the server's
model and image files, so the raw response changes whenever someone adds a model.

### User data (`app/user_manager.py`)

| Route                                         | What it does                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /api/v2/userdata?path=workflows`         | Recursive listing: `[{ name, path, type, size?, modified? }]`, folders first |
| `GET /api/userdata?dir=workflows&full_info=…` | Older listing: paths, or `{ path, size, modified, created }`                 |
| `GET /api/userdata/{file}`                    | The file, or 404                                                             |
| `POST /api/userdata/{file}?overwrite=false`   | Write the raw body atomically; 409 if it exists and `overwrite=false`        |
| `POST /api/userdata/{file}/move/{dest}`       | Move; 404 if missing, 409 on conflict                                        |
| `DELETE /api/userdata/{file}`                 | 204, or 404                                                                  |

- `{file}` is one path segment, so `workflows/a.json` is sent as `workflows%2Fa.json`. The server
  unquotes it, then once more when it still holds a `%` (`user_manager.py`), and refuses paths
  outside the user's folder. A literal `%` must be sent as `%2525`: sent as `%25`, `a%41.json` is
  saved as `aA.json`.
- The user is `default` unless the server runs with `--multi-user`; then the `comfy-user` header
  names a user id from `POST /users`. An unknown user is a 403 on `/v2/userdata` and an
  unhandled error (500) elsewhere **(inferred)**.
- `/v2/userdata` gives `modified` in seconds; `/userdata?full_info=true` gives milliseconds.
- The server knows nothing about workflows. The editor saves them as `workflows/<name>.json` in
  the **editor format**.
- Every route also exists under `/api`.

### The editor format

What File → Save, the workflow browser, the template gallery and the `workflow` PNG chunk hold.

- Version 0.4 (still what the editor writes for the root graph): `nodes`, `links` as tuples
  `[id, fromNode, fromSlot, toNode, toSlot, type]`, `groups`, `extra`, `definitions?`.
  Version 1: links as objects and a `state` block.
- A node has `id` (a number), `type` (the class), `mode`, `inputs`, `outputs`, `properties` and
  `widgets_values`. `title` appears only when it differs from the class's display name.
- `widgets_values` is **positional**: one entry per widget, in the order the editor built them.
  Newer editors also write `widgets_values_named`, the same values by widget name. Older files
  only have the array, and some custom nodes write an object instead. The two can disagree, as in
  gallery templates whose array was edited by hand.
- Subgraphs live in `definitions.subgraphs[]`. An instance node's `type` is the subgraph's UUID.
  Older editors kept a list of the inner widgets that an instance shows on the instance
  (`properties.proxyWidgets`), with their values in its `widgets_values`; newer ones give the
  subgraph an input for each. 110 of the 747 templates of ComfyUI 0.48's gallery still have such
  lists.
- `mode` 2 is muted, 4 is bypassed.
- A field that may be left out can hold `null` instead, which the editor reads the same way.

A file can leave things open that the editor settles as it opens it: two nodes with one id, an input
that names a link which ends elsewhere, an instance without some of its subgraph's inputs, a list
of inner widgets. `EditorWorkflow.normalize` settles them the same way, and what follows reads a
workflow like that.

`EditorWorkflow.toApi` converts it to the API format and `EditorWorkflow.fromApi` back, under
"Layer 3: saved workflows". `EditorWorkflow.widgets` pairs each node's saved values with the names of
its widgets, for showing a workflow rather than running it: it keeps the widgets the API format has no
place for (`control_after_generate`, an upload button), shows a subgraph instance with the widgets it
promotes, and leaves out a node it cannot read instead of failing. `PngMetadata.embed` stores a
workflow in a PNG the way SaveImage does. `effect-comfy/draw` draws a workflow with the two.

## One foundation: `NodeSpec`

All three layers need to read input specs: templates to build parameter schemas, the converter to
know which inputs are widgets and in what order, codegen to write types. So the first module is a
decoder from `/object_info` to a normalized form, used by all three:

```ts
// packages/effect-comfy/src/workflow/NodeSpec.ts (sketch)
export type InputSpec =
  // "*" for any; `default`: what the editor's own widget for the type starts at (`COLOR`)
  | { readonly _tag: "Link"; readonly types: ReadonlyArray<string>; readonly default?: unknown }
  | {
      readonly _tag: "Int"
      readonly min?: number
      readonly max?: number
      readonly step?: number
      readonly default?: number
      readonly control: boolean
      readonly controlMode?: "fixed" | "increment" | "decrement" | "randomize" // where the control starts
    }
  | {
      readonly _tag: "Float"
      readonly min?: number
      readonly max?: number
      readonly step?: number
      readonly default?: number
      readonly control: boolean
    }
  | {
      readonly _tag: "String"
      readonly multiline: boolean
      readonly dynamicPrompts: boolean // the editor picks one of each `{a|b}` when it queues the text
      readonly default?: string
    }
  | { readonly _tag: "Boolean"; readonly default?: boolean }
  | {
      readonly _tag: "Combo"
      readonly options: ReadonlyArray<string | number | boolean | null>
      readonly default?: string | number | boolean | null
      readonly upload?: "image" | "video" | "audio" | "model" // "model": a 3D model, `file_upload`
      readonly control: boolean
      readonly multiselect?: boolean // a MultiCombo, which takes a list of its options
      readonly files?: boolean // the server's files, though they may not look like any (`VAELoader`, `TrainLoraNode`)
      readonly unlisted?: "any" | "inputFile" // what the class takes besides `options`
    }
  | { readonly _tag: "DynamicCombo"; readonly options: ReadonlyArray<DynamicOption> } // takes one key
  | {
      readonly _tag: "DynamicGroup" // rows of its fields, `group.0.field`; takes no value of its own
      readonly min: number
      readonly max: number
      readonly required: Readonly<Record<string, unknown>>
      readonly optional: Readonly<Record<string, unknown>>
    }
  | {
      readonly _tag: "Autogrow" // copies of `template`, `images.image0`; takes no value of its own
      readonly names: AutogrowNames // `{ _tag: "Prefix", prefix, max }` or `{ _tag: "Names", names }`
      readonly min: number // how many copies are required, when the template is
      readonly template: unknown
      readonly required: boolean // whether the template is in `required`
    }
  | { readonly _tag: "Dynamic"; readonly type: string } // another COMFY_*_V3, or one it cannot read
  | { readonly _tag: "Opaque"; readonly type: string } // a definition this module cannot read: no value

export interface NodeSpec {
  readonly classType: string
  readonly displayName: string
  readonly module: string
  readonly outputNode: boolean
  readonly inputs: ReadonlyArray<{
    readonly name: string
    readonly required: boolean
    readonly forceInput: boolean
    readonly spec: InputSpec
  }> // in input_order
  readonly outputs: ReadonlyArray<{ readonly name: string; readonly type: string; readonly isList: boolean }>
}
```

- It is decoded with `Schema` from the raw `NodeDefinition` (which grows `input_order`,
  `python_module`, `output_is_list` and nullable fields), accepting both combo forms and both
  hidden-input forms.
- `NodeSpec.valueSchema(spec)` gives the Effect `Schema` a value for one `InputSpec` must pass:
  `Int` becomes an integer with range checks (of any size, as a seed goes to 2^64 - 1; a bound
  past 2^53, which JSON gives only to the nearest number JavaScript holds, is read as the nearest
  one within it, so the largest seed's `max` reads as 2^64 - 2048 rather than 2^64, which ComfyUI
  refuses),
  `Float` becomes `Schema.Finite` with range checks, `Combo` takes one of its options
  (with `multiselect`, one of them or a list, decoded as the `{ "__value__": [...] }` a prompt holds;
  with `unlisted: "any"`, any text, number, switch or `null`), and a DynamicCombo takes one of its keys. An `ARRAY`,
  `BOUNDING_BOXES` or `COLORS` link takes a list, decoded that way too ("Lists" below). Any other
  `Link`, a DynamicGroup, an Autogrow, another dynamic input and `Opaque` take no value, so it gives none.
  `Schema.toJsonSchemaDocument` then gives the JSON Schema that MCP and the CLI need.
- `unlisted` and `files` are what ComfyUI's own classes do that their definitions do not say, from
  one table in `NodeSpec.ts` by class and input (`unsaid`). `CustomCombo`'s `choice`, the `device` of
  `SelectModelDevice`, `SelectCLIPDevice` and `SelectVAEDevice`, and `ModelAttentionBackend`'s
  `attention` take any value (`VALIDATE_INPUTS` returns true), so that a workflow made for two GPUs
  runs on one; `LoadLatent` takes a file elsewhere than the top of the input folder. Templates,
  `ComfyPreflight` and `FakeComfy` all check by it. A generated class still takes only the listed ones.
- It is pure, tested with a committed `/object_info` fixture that we export from a stock ComfyUI
  ourselves.

## Layer 1: templates

A template is an API-format workflow plus a way to name and set some of its inputs. It stays a
valid ComfyUI workflow: no placeholders such as `PARAM_PROMPT` in the JSON, so the same file still
opens in the editor and runs unchanged.

### Where a template comes from

```ts
TemplateSource = TaggedUnion({
  Inline: { workflow: Workflow }, // either format, from a file or the caller
  Saved: { path: WorkflowPath }, // workflows/<path> in user data
  Gallery: { name: GalleryName, module: optional(GalleryName) } // a gallery template
})
```

The CLI reads files itself and sends `Inline`: a `.json` in either format, or a PNG, whose `prompt`
chunk already is API format, so `comfy run output.png --set seed=7` reruns a result without any
conversion. `saved:<path>` and `gallery:[<module>/]<name>` send the other two sources. The server
converts editor-format workflows, so every surface gets the same result.

### Naming inputs

Every settable input has one canonical address, `<nodeId>.<input>`, such as `6.text`. A caller
can also use:

- `<title>.<input>`, such as `Positive.text`, when that means one input alone. Two nodes may share
  a title as long as only one of them has the input; when both have it, the call fails with the
  candidates. It never sets both (comfy_api_simplified sets every match, which hides mistakes).
- A name from the template's settings, such as `prompt` for `6.text`.

An address always means its own input, as an id names an output node: a node titled `2` gives no
`2.text` while node 2 has a `text`.

Titles and input names can contain dots (dynamic V3 inputs are named `group.field`), so an
address is resolved against the workflow, not split by syntax: every split point is tried, and
exactly one must name a node and one of its inputs.

Node ids break whenever a workflow is re-exported, which is why the docs and examples lead with
titles: rename the nodes you want to set in the editor ("Positive", "Seed"), export, and the
names survive edits.

### Template settings (optional)

```json
{
  "description": "Portrait in a fixed style",
  "params": {
    "prompt": { "input": "Positive.text", "description": "What to draw" },
    "steps": { "input": "KSampler.steps", "default": 30 }
  }
}
```

Settings add names, descriptions and defaults on top of the workflow. They never limit what can
be set: every input is settable by its address, and every value is checked against the server's
`/object_info` whether or not it is declared. They are decoded with `Schema`; no logic lives in
them.

Where they live depends on the format. An editor-format workflow keeps them under one key,
`extra["effect-comfy"]`, which ComfyUI keeps and ignores. In the API format every top-level key is
a node, so there is no room: settings travel beside the workflow, as the `settings` field of the
procedures below, and in the CLI as `portrait.template.json` next to `portrait.json`.

### Checking a template

`Template.make(workflow, specs, settings?)` needs no server: given the node specs, it returns
either the template or **one** error listing **every** problem, so a broken template is fixed in
one pass.

ComfyUI refuses a workflow with any node of a class it lacks, but reads what a node holds only from
the output nodes up. So every node's class is checked, and the rest only on the nodes that a checked
output node reads from: all of the workflow's, or those of a partial run (`outputs`). A node left
beside the graph, or a branch the run leaves out, may hold a file this server lacks. With no output
node to go by, every node is checked. The problems are:

- a node whose `class_type` the server doesn't have (custom node not installed);
- an input name that reads as a misspelling (the silent-drop case): one the class doesn't declare
  that is close to one the node leaves out, unless the two differ only in a number or a last letter
  that both have (`lora_2` beside `lora_1`, `text_b` beside `text_a`, but not `image` beside
  `image1`), or under a dynamic input that does not expand into it.
  A template carries any other undeclared input as it is, since a definition tells neither that a
  class takes any name (a list of LoRAs in `lora_1`, `lora_2`) nor which widgets a script adds to a
  node in the editor, and ComfyUI ignores what a class does not take. So it does with the inputs
  the editor gives some classes itself: the 3D view of `Preview3D` and `SaveGLB`, and a
  CustomCombo's `index` and `option1`, `option2`, ... (`src/internal/editorInputs.ts`, which the
  converter reads too). None of these can be set. A CustomCombo's `choice` is not settable
  either: the editor works its `index` out from it when it queues. Nor are two inputs that a class
  does declare, for the editor to keep something in: the `last_incoming` of `CreateBoundingBoxes` and
  the `branch_names` of `BranchNode`;
- no output node (ComfyUI's `prompt_no_outputs`), once every entry is a node of a known class:
  until then, the one that isn't may be the output node;
- a settings entry that names no input, an ambiguous title, or a linked input, or a default that
  fails its input's checks;
- a current value that is out of range or not in a combo's list (a model file that isn't on this
  server; an image that the server can still have, such as one in a folder under the input folder or marked
  `[output]`, passes), or a DynamicCombo key that none of its options has, or a link in its place
  (ComfyUI would then check none of the option's inputs, and the node would fail when it runs);
- a row past the most a DynamicGroup takes, or an input under it that is of no row;
- a list that is no link (ComfyUI reads every list that a declared input holds as
  `[node id, output]`), or a list value that reads as one ("Lists" below), a link to a node the
  workflow doesn't have or to an output its class doesn't have, or nodes that feed each other in a
  loop;
- a required input left out that no value can be asked for (a link, a DynamicCombo, a CustomCombo's
  `choice`), when every output node misses one, on itself or on a node it reads
  from. ComfyUI runs each output node that misses none and reports the others when the workflow
  is queued. A widget only the editor fills, such as a 3D viewer's state, reads as a link too, so
  a workflow converted from a saved one lacks it; export such a workflow from the editor instead.
  One that takes a list too, such as an `ARRAY`, is a value to set. A run that sets none misses it by
  the same rule, so a parameter that another output node runs without is not `required`.

What is wrong with a value or a link is found by the check that `ComfyPreflight` runs, so the two
agree on it, but for two things. Whether a link's output has the type its input takes is left to the
preflight. A link to an output that is not there, on an input the class does not declare, is refused
only here: ComfyUI runs the node with `None` for it, so the preflight lets it pass.

`DescribeTemplate` and `RunTemplate` read a workflow in the API format as ComfyUI will run it: with
the classes the server replaces (`GET /api/node_replacements`) already replaced, so one saved before
a class was renamed still works, and its addresses carry the new class's input names. A workflow in
the editor format is converted with the classes it names, and a replaced one is reported as
unknown, with the class that takes its place.

```ts
export class TemplateInvalid extends Schema.TaggedError<TemplateInvalid>()("TemplateInvalid", {
  problems: Schema.NonEmptyArray(WorkflowProblem) // one sentence each from WorkflowProblem.describe
}) {}
```

`WorkflowProblem` is one type for every check of a workflow: a template's, `Graph.validate`'s,
`ComfyPreflight`'s, the converter's and the code generator's. A problem about an input says which by
`nodeId`, `classType` and `input`, and one about a value given by another name than its address adds
that `name`.

Each parameter carries its address, the other names it answers to, its title, class, current
value (the default) and its `InputSpec`, from which `NodeSpec.valueSchema` gives the schema a value
must pass. The inputs a DynamicCombo's option adds are parameters like any other, named under it
(ResizeImageMaskNode's `resize_type.width`), at any depth (SaveVideo's
`format.codec.encoding.crf`); a DynamicCombo itself is not, since its option decides which inputs
the node has. A link that takes a list too is one while no node is linked to it: the `bboxes` of
`CreateBoundingBoxes`, say, for what goes where (an empty list, or the one that node last got, leaves the
boxes drawn on its canvas as they are). Such a list is `required` only when no output node can run without
it, since ComfyUI runs those that have what they need. Outputs are the workflow's output nodes, with id and
title, every one of them, even one that misses a required link while another does not. `missing` lists the
required links and lists that the workflow leaves out, and what else a template cannot set (a DynamicCombo, a
CustomCombo's `choice`). `Template.describe` drops it and
the workflow, which the caller already has, and is what `DescribeTemplate` returns.

### Setting values and running

`Template.apply(template, params, options?)` decodes each value with that parameter's schema and
returns a new workflow; a bad value is a `TemplateInvalid` before anything is queued, with the problem that
`Graph.validate` reports for it: `WrongKind`, `NotInteger`, `BelowMin`, `AboveMax`, `UnknownChoice` or
`UnknownOption` (of several choices, the first that is wrong). What only the schema refuses is a `BadValue`:
a value that a link cannot hold, or a list that a combo of several choices cannot. A
required value that neither the workflow nor `params` gives is a `MissingValue` there. The `outputs`
option names the output nodes the run will ask for; a value is then missed only on the nodes those
read from. A list in a link's place is a `MissingValue`, and a link or a DynamicCombo a `MissingInput`,
only when none of those output nodes can run. ComfyUI itself never misses a DynamicCombo: it runs the node
without, which then fails and ends the run of the others too, unless the node has a default of its own, as
`SaveVideo` has for `format.codec`. A template made for some of the output nodes has only those checked: name
the same ones to `apply`, and when the workflow is queued.

A name that matches nothing (`UnknownName`, `UnknownOutput`) carries `closest`, the nearest names,
and its text asks "Did you mean ...?". Each input or output node is offered once, by the nearest of
its names (its title form on a tie). Case is ignored, and near means, best first: the same text, a
name after its node or a file in a folder (`steps` finds `3.steps`, `model.safetensors` finds
`SDXL/model.safetensors`), up to a third of its length in edits (at least one, never every
character, so `9` does not suggest `7`), then containing the text (four characters or more). Only
the best rank is offered, up to three, so `seed` suggests `KSampler.seed` and not also `seen`, and
`Positive.txt` suggests `Positive.text` and not also `Negative.text`.

A value missing from a choice list (`UnknownChoice`, or `UnknownOption` for a DynamicCombo) carries `choices`: the nearest choices
(`Closest`), or when none is near, all of them when there are ten or fewer (`All`, empty when the
server lists none) or how many there are (`Many`). The text repeats the value quoted and escaped,
cut at 200 characters.

The same problems come from `DescribeTemplate` and `RunTemplate` for the workflow and its settings.
The values in `params`, and their names, are checked by `RunTemplate`, which is given them.

What `params` replaces is not checked, so a workflow saved where it had another model runs with one
this server has: `RunTemplate` names those inputs in `make`'s `replacing` option. When the template is
refused all the same, and every class is known, a name among them that means no input, or several, is
reported too, as it may be why the old value is still there. `DescribeTemplate` takes the same names, so
a caller can describe that workflow too (`comfy run --set` passes them). A workflow in the editor's
format is converted first, which still refuses a text with patterns that only the editor fills in
(`{red|blue}`, `%date:yyyy%`), replaced or not.

Three inputs need more than a value:

- **Seeds.** An `Int` whose "control after generate" widget starts at `randomize` is a seed: one
  declared with `control_after_generate: true`, or named `seed` or `noise_seed`. A class can name
  another mode for it to start in (`NodeSpec`'s `controlMode`): ComfyUI 0.46 starts PrimitiveInt's
  `value` and SeedNode's `seed` at `fixed`, and a PrimitiveInt holds a width, a height or a step
  count as often as a seed, so neither is drawn. The mode a widget was left in, which an editor-format
  file saves, is not read. API format doesn't record whether the editor would have randomized a seed,
  so the default is to keep the file's value, which keeps runs reproducible; `randomizeSeeds: true`
  (`--randomize-seeds` in the CLI) draws new ones with Effect's `Random`, so tests can fix them.
  JavaScript numbers are exact only up to 2^53, and ComfyUI's seed range goes to 2^64, so drawn
  seeds stay below 2^53. A larger seed already in a file has lost precision when the JSON was
  parsed.
- **Uploads.** A combo with `image_upload` (LoadImage's `image`) also accepts bytes. The handler
  first checks every value with the given file names standing in, so nothing is uploaded for a
  run that would be rejected. Then it uploads the files and sets the names the server answers
  with (`apply`'s `uploaded` option), skipping the choice list, which was read before the upload.
  `Template.apply` on its own asks no server, so there a value for such an input may be a file that the
  list lacks. `RunTemplate` can ask for the list again, and refuses one that is not on that.
  The template is read with `make`'s `uploading` option naming those inputs, so the file a saved
  workflow holds there need not be on this server: a workflow saved where it had another image runs
  once a file is uploaded for it. `DescribeTemplate` takes the same names as `uploading`, so a
  caller can describe that workflow too (`comfy run --upload` passes them).
- **Outputs.** `outputs` names output nodes by id or title (`Template.outputNodes`) and maps to
  `partial_execution_targets`, so a template with a preview branch and a final save can run only
  the save. ComfyUI checks only those, and `RunTemplate` passes `outputs` to `Template.make` too
  (`MakeOptions.outputs`), so an unknown output, an empty list (`NoOutputNode`), or a run whose
  every named output node misses a required input fails before any file is uploaded or queued.
  `DescribeTemplate` takes them too (`comfy run --only` passes them), so a caller can describe a
  workflow whose other outputs need a model this server lacks.

The procedures, beside `Run` in `ComfyRpcs`:

```ts
export const DescribeTemplate = Rpc.make("DescribeTemplate", {
  payload: {
    source: TemplateSource,
    settings: Schema.optional(TemplateSettings),
    replacing: Schema.optional(Schema.Array(Schema.String)), // inputs a value will be given for
    uploading: Schema.optional(Schema.Array(Schema.String)), // inputs a file will be uploaded for
    outputs: Schema.optional(Schema.Array(Schema.String)) // output nodes a run will ask for
  },
  success: Template.Description, // parameters and outputs
  error: Schema.Union([PromptValidationError, TemplateInvalid, ConversionFailed, WorkflowNotFound, ComfyRequestError])
}).annotate(Tool.Readonly, true)

export const RunTemplate = Rpc.make("RunTemplate", {
  payload: {
    source: TemplateSource,
    settings: Schema.optional(TemplateSettings),
    params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)), // any name to value
    uploads: Schema.optional(Schema.Record(Schema.String, Upload)), // any name to { filename, bytes }
    randomizeSeeds: Schema.optional(Schema.Boolean),
    outputs: Schema.optional(Schema.Array(Schema.String)),
    front: Schema.optional(Schema.Boolean),
    promptId: Schema.optional(NewPromptId),
    previews: Schema.optional(Schema.Boolean)
  },
  success: RunEvent,
  error: Schema.Union([TemplateInvalid, ConversionFailed, WorkflowNotFound, ...RunErrors]),
  stream: true
}).annotate(Tool.Destructive, false)
```

`RunTemplate` describes, applies, then runs exactly as `Run` does, with the same `RunEvent`s, the
same retry-safe `promptId` and the same errors. It adds no event types: callers map node ids to
titles with the outputs `DescribeTemplate` returns.

It also sends what the editor sends beside a prompt: the workflow itself, as
`extra_data.extra_pnginfo.workflow`, so that a file ComfyUI saves opens in the editor as it was made.

- The workflow has the values that ran (`EditorWorkflow.withValues`): the params, the seeds that were
  drawn, the names of the uploaded files. All else is as the source has it, its notes, groups and
  muted nodes included, so whoever gets such a file can read those, as with a file made in the editor.
- `extraData.extra_pnginfo` replaces it: `{}` writes nothing beside the prompt. `comfy run --no-embed` and
  `comfy mcp --no-embed` send that for every run that doesn't set its own, and a `TemplateTool` takes an
  `extraData` of its own.
- A source in the API format has no such workflow. Its files hold the prompt alone, which the editor
  opens too, laying the nodes out itself.
- A workflow that cannot hold the values is left out as well, since a file that opens with other values
  than it was made with misleads. The run goes on, and says so in the log at debug level. It happens
  when one saved value feeds two inputs that ran with different ones: with `randomizeSeeds`, which the
  template tools of `comfy mcp` always use, two samplers that share one seed each get their own. It also
  happens when a run gives a list to an input that is only a socket in the editor, such as that `bboxes`.
- It is made only when the prompt is queued, after the uploads, so a retry that finds its prompt
  does neither again.

For a saved workflow, `SavedWorkflow.make(path, params)` gives the `source` and the `params`, which TypeScript
checks when it knows the server ("Live types" below).

### Node definitions, cached

The handlers need specs for the classes a template uses. They fetch `/object_info/{class}` per
class, not the whole `/object_info` (which is large and lists every model file), and cache them
in a `Cache` (`internal/nodeClasses.ts`). A class the server lacks is cached as absent; a failed
fetch is not cached. A class whose definition fails counts as absent too: ComfyUI answers 500 for
it each time, but a 500 can also mean something else, so the handlers then look whether the whole
`/object_info` has the class, which leaves out those that fail. `GetObjectInfo` for one class goes
by the same rule, but always asks ComfyUI. A class is kept for a minute, and the cache starts over
when the WebSocket has reconnected since it was filled (`ComfyConnection.connects` counts
connections without opening the socket), because a restarted server may have new custom nodes.
Combo lists change without a restart, when a model is downloaded or an image uploaded, so a
check that finds a choice or a class the kept classes lack fetches the template's classes again
and checks once more before it fails.

### On each surface

- **RPC and host:** the two procedures above. A remote client sends the workflow; the host
  validates against its own server.
- **CLI:** the hand-written `comfy run` covers both procedures. `RpcCli` derives no
  `describe-template` or `run-template`, since their payload is a whole workflow, which is a file,
  not a flag.

  ```sh
  comfy run portrait.json --set prompt="a cat in a hat" --set seed=7 --out ./images
  comfy run portrait.json --set Positive.text="a cat" --upload LoadImage.image=./cat.png
  comfy run portrait.json --only "Save Image"   # run one output and what it needs
  comfy run output.png --randomize-seeds        # rerun a saved image with new seeds
  comfy run portrait.json --params              # list the parameters, their types and values
  ```

  A plain `comfy run file` still sends the workflow as it is, through `Run`. Any template flag,
  or a `<name>.template.json` beside the file (or `--settings file`), sends it through
  `RunTemplate`, so every value is checked against the server first and every problem is printed
  at once, as `TemplateInvalid` JSON on stderr. `--set` takes `key=value`, split at the first `=`, so
  a value can be empty (`--set Negative.text=`), which `Flag.KeyValuePair` refuses. Its values
  are strings, so `Template.valuesFromText` reads each by the type of the input its name means
  (from `DescribeTemplate`): numbers for `Int` and `Float`, `true`/`false` for `Boolean`, the
  matching choice for `Combo`, and the text itself otherwise. A number is read from decimal text
  only (`7`, `-3`, `7.5`, `.5`, `1e-4`), the text `Schema.isStringFinite` takes, as an `RpcCli`
  number flag reads it: `0x10`, `1_000`, `5.` and text with spaces around it stay text, and fail
  as a `WrongKind` whose text asks for decimal digits, and so does `1e999`, which is no finite number.
  JSON-parsing every value would turn the prompt `007` into `7`. Only an input that takes a list reads
  JSON (`--set 'Palette.color_palette=["#F4A261"]'`), and one of several choices only what is none of
  them. A `.png` file is read by
  `PngMetadata.workflow`, from its `prompt` chunk.

  `--out dir` is made, parents too, before the prompt is queued. When the prompt succeeds, every
  file it saved in ComfyUI's output folder (`ComfySchema.filesOf`: images, videos, sounds, 3D
  models, whatever key the node lists them under) is saved in `dir`, in the subfolder it has
  there, so two files of the same name in different subfolders both stay. Previews (`type:
  "temp"`) are left out; when that leaves nothing to save, the command says so on stderr. A file
  whose subfolder or name would not stay inside `dir` (a `..`) fails the command before anything
  is saved.

- **MCP:** `RpcMcp` gives `SearchTemplates`, `DescribeTemplate` and `RunTemplate` as tools; the agent finds
  a template, describes it, then runs it. `comfy mcp portrait.json` also registers one tool per workflow file named on
  the command line, through `TemplateTools.layer`, named after the file, whose input schema is the
  template's parameters, so an agent sees `portrait({ prompt, seed })` instead of a workflow.
  Per-template tools are opt-in: a file becomes a tool only when someone names it. They are
  derived from `DescribeTemplate` when the server starts: a template with declared `params` shows
  those as the tool's inputs, one without shows every settable input, each typed and ranged as the
  server's node definition says, and optional when it has a value. Claude's API refuses a tool with an
  input whose name has a space or another character outside `[A-Za-z0-9_.-]`, or over 64 of them, so
  the tool calls `Load Checkpoint.ckpt_name` `Load_Checkpoint.ckpt_name` and describes it by the
  template's own name. A choice input shows the
  server's choices but takes any value of their type, since the files it lists change while the
  tool is served; the run checks it, against a list it reads again once ComfyUI restarts. Seeds
  the call leaves out are drawn anew, as the editor does after each run. The tools are passed to
  `McpServer.layerStdio` as `registrations`, so they are listed before the first request;
  registering later would race the client's first `tools/list`. Like `RpcMcp`'s streaming tools, a
  template tool returns `{ count, last }`, so the agent gets `Succeeded` and its outputs, and with them
  `nodeErrors` when ComfyUI left an output node out.
- **Effect UI console:** the Run page in `docs/effect-ui-plan.md` builds its form from
  `DescribeTemplate`'s parameters instead of mapping `/object_info` in app code.

## Layer 2: a typed builder

For writing new workflows in TypeScript with the compiler checking links and values. It produces
an API-format `Workflow`, so everything in layer 1 (validation against the live server, running)
applies to its output unchanged.

### `comfy codegen`

```sh
COMFYUI_URL=http://gpu:8188 comfy codegen --out src/comfy-nodes.ts
comfy codegen --out src/comfy-nodes.ts --check        # fail if the server's nodes changed
comfy codegen --out src/comfy-nodes.ts --module nodes --module comfyui-kjnodes
comfy codegen --out src/comfy-nodes.ts --classes KSampler,SaveImage --classes LoadImage   # just these
comfy codegen --out src/comfy-nodes.ts --from-workflows txt2img.json --from-workflows fox.png  # what they use
comfy codegen --out test/nodes.ts --import ../src/graph/index.ts   # where `Graph` comes from
comfy get-object-info > object_info.json                   # save the node list once
comfy codegen --out src/comfy-nodes.ts --check --object-info object_info.json   # then no server
```

It reads `/object_info` through `GetObjectInfo` and the version through `GetSystemStats`, decodes
the classes with `NodeSpec`, and writes one module (`NodeCodegen.generate`): one `Graph.node` per
class, in plain data, with the class's description and each input's tooltip as doc comments so an
editor shows them on hover. The module is generated code the caller commits, and the command writes
it only when it changes (`NodeCodegen.sync`), so a watcher does not rebuild for nothing. `--module`
keeps the classes of the `python_module`s named: an exact name (`nodes`), a dotted prefix
(`comfy_extras`), or a custom node package's folder (`comfyui-kjnodes` for
`custom_nodes.comfyui-kjnodes`). With `--object-info <file>` it reads a saved `/object_info` body
instead and calls no server, so CI can check the module without one; the module then records no
ComfyUI version. **That file names every model on the server, and every image in its input folder.**
Keep one saved from a server you use out of a public repo. For CI, save it from a ComfyUI with the
same custom nodes and no models or images: `codegen` writes neither, so the module is the same, but
for lists of folders. `comfy convert <workflow> [--object-info <file>] [--out <file>]` does the same
for editor conversion: `EditorWorkflow.toApi` with the classes from the file, or from
`GetObjectInfo` for just the classes the workflow uses.

A project that uses a few dozen classes need not write the hundreds a server has, nor download its
whole node list (several megabytes with many custom nodes). `--classes` names classes, comma
separated or one flag each, and `--from-workflows` takes the classes of a workflow file: JSON in
either format, or a PNG ComfyUI saved, read as `run` reads one. Of an editor workflow it takes the
classes of its nodes and subgraphs (`EditorWorkflow.classTypes`), but not the editor-only ones
(`EditorWorkflow.VirtualNodes`: `Note`, `MarkdownNote`, `Reroute`, `PrimitiveNode`, KJNodes'
`SetNode` and `GetNode`), which the editor replaces and never queues. Either flag, or both, makes
the command ask the server for each of those classes alone, four at a time
(`NodeCodegen.fetchClasses`), rather than for the whole list, or with `--object-info` pick them
from the saved one (`NodeCodegen.selectClasses`). `--module` then keeps those of its modules, so
`--from-workflows` with `--module comfyui-kjnodes` writes the KJNodes classes the workflows use.
Only the classes named are written: an input links by type, never by the class of the node it
reads, so no class needs another. `--check` with the same flags compares just those classes.

ComfyUI answers `GET /api/object_info/{class}` for a class it lacks with `{}`, so a misspelled class
would otherwise give an empty module. A class the server or the list lacks, or whose definition
fails there, fails the command with `MissingNodeClasses` before anything is written, naming each with
the nearest classes by name or display name. A `--module` that no class of the whole list is in
fails the same way. A saved list offers every class it has; asked one class
at a time, the server names no others, so there the nearest are among the classes asked for.

The command's steps are library functions, for a build script that writes the module itself, as
`examples/src/codegen.ts` does. `NodeCodegen.fetchClasses(classes, (nodeClass) =>
comfy("GetObjectInfo", { nodeClass }))` gets the specs (`effect-comfy/graph` does not depend on
the client, so the fetch is passed in), `NodeCodegen.sync(file, specs, options)` writes the module
when it changed and says whether it did, and `NodeCodegen.check(file, specs)` fails with
`Outdated` or `Unreadable` as `--check` does. Both take Effect's `FileSystem`, so they run on any
platform that provides one.

```ts
// generated
import { Graph } from "effect-comfy/graph"

export const KSampler = Graph.node("KSampler", {
  inputs: {
    model: Graph.link("MODEL"),
    seed: Graph.int({ default: 0, min: 0, max: 18446744073709552000, control: true }),
    steps: Graph.int({ default: 20, min: 1, max: 10000 }),
    sampler_name: Graph.combo(["euler", "euler_ancestral", "dpmpp_2m" /* ... */], { default: "euler" }),
    positive: Graph.link("CONDITIONING")
  },
  outputs: [["LATENT", "LATENT"]]
})
export const CheckpointLoaderSimple = Graph.node("CheckpointLoaderSimple", {
  title: "Load Checkpoint",
  inputs: { ckpt_name: Graph.file() },
  outputs: [
    ["MODEL", "MODEL"],
    ["CLIP", "CLIP"],
    ["VAE", "VAE"]
  ]
})
```

```ts
// user code
const [model, clip, vae] = Nodes.CheckpointLoaderSimple({ ckpt_name: "sd_xl_base_1.0.safetensors" })
const positive = Nodes.CLIPTextEncode({ text: "a cat", clip })
const latent = Nodes.KSampler({ model, positive, steps: 30 /* ... */ })
const image = Nodes.VAEDecode({ samples: latent, vae })

const { workflow, ids } = Graph.compile({
  saved: Nodes.SaveImage({ images: image, filename_prefix: "cat" }, "Save")
})
```

- **A call makes a node.** A node class is a function of the node's inputs and, optionally, its
  title. What it returns belongs to no workflow yet, so it can be shared by several. It can be made
  anywhere (a constant, a helper, a loop) with no builder to pass around.
- **Outputs, by position or by name.** `const [model, clip] = loader` and `loader.CLIP` read the
  same outputs. Positions are ComfyUI's, and taking one more than the class has is a compile error
  where it is used. A name says more when only a later output is wanted.
- **What `Graph.compile` leaves out.** The workflow has the nodes it is given and every node they
  read from. A save or preview node is read by no other, so one that is made and not given is left out
  silently. Nothing at run time can tell it from a node meant for another workflow, and the types
  cannot see a value that was dropped, so nothing catches this. Three things make it unlikely: making
  the save nodes in the record `compile` takes; `ids`, which has only the names in that record, so
  reading a forgotten one's results does not compile; and TypeScript's `noUnusedLocals`, which flags a
  save node kept in a constant and never used. In `Graph.build` a node is added as it is made, so none
  can be forgotten.
- **When to use `Graph.build`.** For changing a workflow rather than writing one: `onto` and
  `replaceUses`, and also `scope` and `memo` (all below). `graph.add(Class, inputs, { title })` adds a
  node there, checked as a call is, and called nodes can be read there too.
- **Links are typed.** An output is an `Output<"MODEL">`; a `Graph.link("MODEL")` input accepts
  only that, `Graph.link("IMAGE", "MASK")` either, `Graph.link("*")` any. A node with one output
  can be passed directly; a node with several is not itself an output. A value input takes an output of
  its type too, or, as ComfyUI declares some, of others: `links: ["FLOAT", "INT"]`. An output of several
  types (`MESHY_TASK_ID,STRING`) goes into any input as far as the types tell, and `Graph.validate`
  checks it. An `ARRAY` input takes a list as well, of any JSON, since each node reads another ("What goes
  where in a picture" below). A server's definitions don't tell it from an `IMAGE`, which only a node can
  give, and ComfyUI checks neither (`src/internal/linkValues.ts`).
- **Values are typed loosely and checked at run time.** `int` and `float` are `number` in the
  types; ranges are checked by the same schemas as templates when the workflow is run (or
  described) against the live server, and by `Graph.validate` and `ComfyPreflight` before it is
  queued (below). Combos with a fixed list (samplers, schedulers) become
  string-literal unions, and their `options` keep the list as literal types, also through
  `Graph.optional`: `Graph.toSchema(Nodes.KSampler.inputs.sampler_name)` (below) takes exactly
  the names a call does. Combos that list server files (`Graph.file`: anything with an upload
  option, an empty list, or values that look like file names) take any `string`, because the module is
  committed and shared: a server's model list in it would be stale the day a model is added, wrong
  for whoever uses another server, and public in a public repo. saintno's comfyui-sdk writes the
  list into its types, and that is its main weakness. The names have a file of their own instead, which
  is not committed and only makes suggestions ("Model names" below). A file name is one with an extension
  (`SD1.5/model.safetensors`); a slash alone is not, since fixed lists hold choices such as
  `hed/pidi/scribble/ted`. `VAELoader`'s `vae_name` and `TrainLoraNode`'s `existing_lora` are
  file lists by name: ComfyUI adds `pixel_space` to the VAEs it finds and `[None]` to the LoRAs, so on a
  server without any the list is neither empty nor of file names. A list of folders (the input
  subfolders `LoadImageDataSetFromFolder` offers) cannot be told from a fixed list, so it is typed by
  the folders the server had.
- **Values only the editor knows.** For some types of its own (`COLOR`, `CURVE`, `BOUNDING_BOX`,
  `IMAGECOMPARE`, ...) the editor draws a widget, and so can a node pack's script for one it made up.
  ComfyUI does not say what their values look like, so such an input
  (`Graph.widget("COLOR", { default: "#ffffff" })`) takes any JSON, or an output of its type. It is one
  the editor has a widget for (`src/internal/editorInputs.ts`), one the class says is not for linking
  (`socketless`), or one with a default. Where a widget holds no value (a comparison, a 3D view), the
  default is what the editor sends for it. Two of these types hold lists, as the nodes that read them
  show, and take only a list: `BOUNDING_BOXES`, of any JSON, and `COLORS`, of text.
- **Defaults.** An input with a default can be left out or given as `undefined`; `Graph`
  sends the default, as the editor would. A default that may be `undefined`
  (`Graph.int({ default: seed })` with a `seed` read from somewhere) is none, in the types too, so
  the input must be given. A combo's default is the one the server names, or its first option when
  that is unset or empty (`""`, `0`), as in the editor. A default that is not one of the options is
  none: the server refuses a value not in the list, so the input must be given. A value shown as a
  socket (`forceInput`) has no default.
- **Lists.** A list value (a palette, bounding boxes, a multiselect) is sent as
  `{ "__value__": [...] }`, as the editor sends it: ComfyUI reads a bare list as a link. One list cannot be
  sent at all, that of one text and one number, such as `["cat", 2]`. ComfyUI unwraps a list when it checks
  the prompt, looks for links again when it runs it, and takes this one for output 2 of node `cat`. That
  output replaces the list without a word, and without such a node ComfyUI's worker ends, and every prompt
  fails until it is restarted (0.48.0). So a node given one throws `Graph.ListReadsAsLink`, and templates,
  `Graph.validate`, `ComfyPreflight`, `DryRun` and `comfy to-ts` refuse a workflow that has one. `Run` sends
  a workflow as it is, so check one from elsewhere before. The number has to be sent as text. `Graph` and
  `comfy to-ts` refuse the list on any input, also where ComfyUI does no harm with it: a `STRING` becomes the
  list's text and a `BOOLEAN` true, and an input the class does not declare is passed over. A MultiCombo
  (`Graph.combo(options, { multiselect: true })`, or `Graph.file({ multiselect: true })`) takes a list
  and no lone choice, which ComfyUI would hand to the node as text, and must be given: it has no default.
- **Escape hatch.** `Graph.unchecked("Any Class", inputs, title)` makes a node without generated types
  and returns `.output(slot)`, for a class the generated file doesn't know yet. `graph.node` adds one
  in `Graph.build`. Their inputs are not checked, but a node of several outputs given whole does not
  compile there either.
- **Names.** Class names that aren't identifiers (`Image Save|pysssss`), are reserved words
  (`delete`), or clash with another export, are exported under a sanitized name that no class
  really has and also by their real name (`Nodes["Image Save|pysssss"]`). Class names are unique
  in ComfyUI, so a flat namespace is enough. A repeated output name gets its slot (`IMAGE_1`),
  added again when another output is already called that.
- **Dynamic inputs.** ComfyUI's V3 dynamic inputs are typed by what they expand into, and `Graph`
  writes the dotted names ComfyUI reads:
  - An Autogrow (`Graph.autogrow(template, { names, min })`) takes a list of what its template
    takes, `images: [a, b]`, sent as `"images.image0"`, `"images.image1"`; one named from a list
    (`names: ["a", "b"]`) takes at most that many, or the values by name (`values: { b: x }`). It
    can be left out when `min` is 0 or its template is optional, as ComfyUI requires the first
    `min` copies only of a required template.
  - A DynamicCombo (`Graph.dynamicCombo({ png: { ... }, exr: { ... } })`) takes one option with the
    inputs it adds, `format: { exr: { bit_depth: "32-bit float" } }`, or its key alone,
    `format: "png"`, when the option needs no input; the option's inputs get their defaults and
    follow as `"format.bit_depth"`, an option within one as `"format.save_mode.fps"`. It has no
    default and takes no output: ComfyUI selects no option for one left out or linked, and then
    reads none of the inputs under it.
  - A DynamicGroup (`Graph.dynamicGroup(fields, { min, max })`) takes a list of rows of its
    fields, each with its defaults, sent as `"loras.0.lora_name"`. It can be left out when `min` is
    0: ComfyUI counts the rows against `min` and `max` whether the input is optional or not.
  - Any other (`Graph.dynamic`, such as `COMFY_DYNAMICSLOT_V3`) takes any keys under its name, as
    `"slot.value0"`, each a value or an output, not checked.

  The counts (`min`, `max`, a list's length) are not in the types; ComfyUI checks them.

- **Ids.** Nodes are numbered from 1, as strings: `Graph.compile` puts each after the nodes it reads,
  and `Graph.build` keeps the order they were added in. The title, or the class's display name, goes in
  `_meta.title`, so the result is also a good template. `compile` returns `ids`, the id of each
  node it was given, to find a run's outputs by node. For `build`, `Graph.nodeId` reads a node's id
  from what `add` or `node` returned, or from one of its outputs, also for a node with no output (a
  `SaveImage`), and `Graph.buildWith` returns what the function given to it returns beside the
  workflow. The `ids` option of all three names nodes otherwise: `"semantic"` by their titles (`upscale/KSampler`, a `.` written
  `_`, a repeat numbered `_2`), and `"content"` by a hash of the class, title and inputs, whose
  links name the nodes they read by their hashes, so a node keeps its id when another it does not
  read is added or moved.
- **Parts.** A part of a workflow is a function that takes outputs and returns outputs, and two parts
  share a node by being given it. In `Graph.build`, `graph.scope(name, (graph) => ...)` puts the titles
  of the nodes added in it under `name` (`upscale/KSampler`), so a part added twice gives its nodes
  titles of their own, which a template names their inputs by. `graph.memo(Class, inputs)` adds a node as `add` does, unless the
  workflow already has one of that class with the same inputs (links that read the same output),
  which it returns: two parts that each load the same model load it once.
- **Onto a workflow that exists.** The `onto` option adds the nodes to a workflow already there, one
  saved in the editor or built earlier, whose own nodes keep their ids.
  `Graph.findSingle(workflow, Class)` is `ApiWorkflow.findSingle` for a node class: it gives the one
  node of that class as `add` returns one, so its outputs are typed, and fails with
  `SingleNodeNotFound` rather than guess. `graph.replaceUses(from, to)` has every node that reads the
  output `from` read `to`:

  ```ts
  const withLora = Result.map(Graph.findSingle(saved, Nodes.CheckpointLoaderSimple), (loader) =>
    Graph.build(
      (graph) => {
        const lora = graph.add(Nodes.LoraLoaderModelOnly, { model: loader.MODEL, lora_name: "ink.safetensors" })
        graph.replaceUses(loader.MODEL, lora)
      },
      { onto: saved }
    )
  )
  ```

  Both outputs carry their ComfyUI type, so what reads a `CLIP` cannot be given a `MODEL`. The new
  output's node and all it reads from are left alone: the LoRA goes on reading the loader. PyTorch's
  `replace_all_uses_with`, which this is named after, replaces that input too unless told not to, and
  the node then reads itself. Nodes added after the call read what they are given.

### Model names: `comfy models`

```sh
comfy models --out src/models.d.ts                                   # the names this server has
comfy models --out src/models.d.ts --object-info object_info.json    # then no server
```

With this file in the project, an editor suggests the server's files where a loader takes one:
`Nodes.CheckpointLoaderSimple({ ckpt_name: "` lists the checkpoints. It changes nothing else:

- **Any other string is still taken,** so a name from a variable, a form or another server compiles, and
  so does everything in CI or a fresh clone, where the file is not there. A misspelled name is for
  `ComfyPreflight` to find, against the server that will run it.
- **How it works.** `effect-comfy/graph` exports an empty interface, `ModelNames`. The file, which holds
  declarations only and which nothing imports, adds the names to it by class and input
  (`CheckpointLoaderSimple: { ckpt_name: ... }`), and the types of a node class look themselves up there.
  A node module generated before `comfy models` existed works without being written again.
- **Where the names come from.** They are the choices the server gives for each input in
  `/object_info`, so a custom node's loader has what it really takes, filtered as it filters it.
  ComfyUI does not say which model folder an input reads, and nothing here guesses one. An input gets no
  suggestions when its list is empty, is of folders rather than files, or is one the editor asks for
  later (`remote`). Neither does one the editor uploads files for, such as `LoadImage`'s `image`. The rows of
  a DynamicGroup do (`LoadLoraModel`'s `loras`).
- **Keeping it out of git.** The names may be private. The command has git ignore the file before it
  writes a name: unless git ignores it already, it adds the file to the `.gitignore` beside it, and says
  so. It refuses to write a file that git tracks, and one that is not a `.d.ts`, which a build would
  compile into its output. The names do not show up in the declarations a build writes for code that
  calls a loader.
- **Where to put it.** In a folder the project's `tsconfig.json` includes. A wildcard there (`src`) skips
  folders whose name starts with a dot, so `.comfy/models.d.ts` would have to be listed.
- **When it is out of date,** the suggestions are, and nothing else: run the command again after adding
  a model.

### Live types: a content mapper

TypeScript 7.1 runs a program that a package names, a _content mapper_, to get code for a file it cannot read
itself. `effect-comfy-cli` has one for files that end in `.comfy`, which answers with what the running ComfyUI has.
So there is no file to write, to keep out of git or to bring up to date. The package README says
[how to set it up](../packages/effect-comfy/README.md#types-from-your-comfyui). `comfy models` stays, for
older versions of TypeScript.

- **What it answers.** The model names, as `comfy models` writes them, and the inputs of each saved workflow. Those
  go into a second empty interface of the library, `SavedWorkflowInputs`, where `SavedWorkflow.make` looks up the
  path it is given. They have the names and types that `RunTemplate` takes, and are worked out as it does. An editor also
  shows the number, switch or choice each input was saved with, but no text, which can be a prompt or a key. A workflow that
  ComfyUI cannot run takes any inputs, and the reason is in a comment beside its path. Editors do not show it, but
  `TS_CONTENT_MAPPER_DEBUG=1` has `tsc` print it.
- **What it asks ComfyUI.** For all node classes at once, which the model names are in, then for each workflow with
  `DescribeTemplate`. A host sends that to the ComfyUI it has for saved workflows (`--userdata-backend`), which also
  runs them. When its ComfyUIs share their storage (`--storage shared`), both go to any of them, so the types can be
  those of another ComfyUI than the one that runs the workflow. A host with several and neither of these options
  refuses to list the workflows, and then there are no types. `COMFY_BACKEND` names one for everything the mapper
  asks, with any host. The host has to be 0.0.8 or newer: an older one stops using a ComfyUI for a while when saved
  workflows have a node class whose definition fails.
- **One file of the library stands for the server.** A mapper is asked about files only, and never about `.json`, which
  TypeScript keeps to itself. So the modules of the two interfaces have TypeScript load `live.comfy`, and a project
  needs no file of its own. Its text is not read. Without a mapper, TypeScript reads `live.d.comfy.ts` in its place,
  which adds nothing. A copy of each workflow in the project would have to be kept in step with ComfyUI, which is what
  this is there to avoid.
- **What is an error.** A wrong name or type for an input of a workflow that TypeScript knows. A path it does not know, an
  address (`6.text`) and a model's name are not: they may be right on the server that runs them.
- **How TypeScript hears of a change.** It asks again when a file that the mapper named changes. So the mapper looks
  at ComfyUI every ten seconds: what is in each model folder, when each workflow was saved, and whether ComfyUI has
  started anew (`server_boot_id`), since it can have other nodes then. It leaves out `custom_nodes` and `datasets`, which
  ComfyUI names beside the model folders: it would list every file in them, and none is a model. A folder that ComfyUI
  fails to read counts as empty. When what it finds is not what it was, or ComfyUI did not answer the look before, the
  mapper asks for everything anew. It does so once more a minute later, for a new model that a host did not know of
  yet: a host keeps a node class for that long, with the models it lists. When ComfyUI answers a look but not that, the
  mapper asks again after 10 seconds, then 20, and so on up to five minutes, since ComfyUI goes through all its folders
  each time. It keeps to that pause when ComfyUI misses a look meanwhile, and ends it when a look finds a change. When the types are not what they were, it writes to `~/.cache/effect-comfy/live-types/changed`, the file it
  named, and again every five seconds for a minute, since TypeScript can miss a change that comes before it has started
  to watch. TypeScript watches no folder as close to the top of the disk as `/root/.cache/effect-comfy`.
- **What it can miss.** New nodes after a restart that no look ran into, where nothing says that there was one: a ComfyUI
  older than 0.47 gives no such id, nor does a host with several. A model that one ComfyUI of such a host gets when
  another has it already, since the host lists the models of all as one. And the choices that a custom node reads from a
  file of its own. With `COMFY_BACKEND`, a host is no reason to miss anything. The rest comes with the next change that
  the mapper does see. Asking for everything now and then would find it, but each time ComfyUI looks through its folders
  for that.
- **How long TypeScript waits.** An editor stands still while the mapper opens a project, so the mapper gives ComfyUI
  five seconds at most. What a slower ComfyUI has comes later, as a change. That can take minutes: a call about node
  classes or a workflow may take five, and each of the quick ones that look for a change may take one. TypeScript 7.1
  itself waits five seconds for a mapper's first answer, and then reports an error. So the program gives that answer
  before it loads the rest of its code, which can take longer than that on a busy computer.
- **What a build gets.** Nothing, when it writes declaration files: TypeScript spells out the types it infers there, so
  whatever a program exports could name the files on somebody's server.

### Versioning

The generated file ends with `generatedFrom`: `comfyui_version` from `/system_stats` and, per
class, a hash of the declaration it generated. Since a file class's choices are not in the
declaration, a new model on the server changes no hash. `comfy codegen --check` regenerates the
hashes and compares them with the file's, for CI: when they differ it prints the classes that
changed, are new on the server and are gone from it. Only the hashes of the
`export const generatedFrom = {` declaration are read, so a hashes block quoted in a server's
description, tooltip or choice never is. A formatter may change their quotes, whitespace and
trailing commas; a file whose hashes cannot be read is reported as such rather than compared: one
not generated, one with a line added to `generatedFrom` by hand, or one with a quoted key that JSON
cannot decode (a hand-written `\x41`), since that key's text is unknown. Either way the command
prints the message, says to run it again without `--check`, and fails with
`RpcCli.ProcedureFailed` (tag `codegen`), so the process exits non-zero. A program that checks the
file itself, as `examples/src/codegen.ts` does, runs `NodeCodegen.check`, which reads it with
`NodeCodegen.recordedHashes` and `NodeCodegen.drift`, and fails with `NodeCodegen.Outdated` or
`NodeCodegen.Unreadable`, whose messages only say to generate the file again. At run time a
mismatch shows up anyway as a `TemplateInvalid` from the layer 1 check, naming the node and input,
so the generated types never become the only check.

### From a workflow to code: `comfy to-ts`

```sh
comfy to-ts workflow.json --out src/workflow.ts           # beside the src/nodes.ts codegen wrote
comfy to-ts output.png --nodes ../nodes.ts --out src/workflows/fox.ts
comfy to-ts workflow.json --omit-defaults                 # more of it checked, and its defaults filled in
comfy to-ts workflow.json --object-info object_info.json  # then no server
```

A workflow made in the editor becomes a module that calls its node classes, to change it and give it
parameters in code. The command reads the file as `run` does (the API format, the editor's
format, or a PNG ComfyUI saved), converts the editor's format with `EditorWorkflow.toApi` as
`convert` does, takes the classes from `--object-info` or from `GetObjectInfo` for just the classes
the workflow uses, and prints the module (`GraphCodegen.generate`) or writes it to `--out`.
`--nodes` is where the module imports the node module `comfy codegen` wrote, as an import names it
(default `./nodes.ts`), and `--import`, as for `codegen`, where it imports `Graph` from.

```ts
import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

const [model, clip, vae] = Nodes.CheckpointLoaderSimple({ ckpt_name: "v1-5-pruned-emaonly.safetensors" })
const positive = Nodes.CLIPTextEncode({ text: "a cat in a hat", clip }, "Positive")
// ...
const saveImage = Nodes.SaveImage({ images: vaeDecode })

export const { workflow, ids } = Graph.compile({ saveImage })
```

- **Order and names.** One statement per node, after the nodes it reads from and otherwise in the
  workflow's order. A constant is named after the node's title when it has its own, else its
  class, in camelCase (`kSampler`, `positive`), cut to 40 characters, and numbered when taken
  (`loadImage2`) or when it would be a reserved word or one of the module's own names. A node with
  several outputs, of which the workflow reads the first ones, gives each a constant named after the
  output (`const [model, clip, vae]`). A class
  whose name is no identifier is read by its real name (`Nodes["Image Save|pysssss"]`), as the
  node module exports it.
- **Inputs.** A link reads its source's output by its constant (`clip`), by name
  (`loadImage.MASK`), or as the source itself when it has one output. A value equal to its input's
  default is left out, as `Graph` sends the default. A list is written as the list, which `Graph` sends as
  `{ "__value__": [...] }`, and a whole number past 2^53 as all the digits of the value it holds
  (the shortest text that reads back as it has digits it does not hold).
  Dynamic inputs are written as `Graph` takes them: an Autogrow's copies as a list (a hole for a
  copy the workflow skips) or by name, a DynamicCombo's option as `{ key: { ...its inputs } }` or
  the key alone, a DynamicGroup's rows as a list of objects.
- **Nothing is left out.** `Graph.compile` is given every node that saves or previews something, and
  every node that nothing reads.
- **Where each node is.** `Generated.nodes` has, for each node, where its statement, the names it
  declares and each of its inputs stand in the source, by the workflow's own ids and keys
  (`loras.0.strength`), so that a program can link the code to the graph. `keepDefault` says which
  inputs to write although they hold their default. `width` lays the code out for other than 120
  columns. With fewer, a node can get one name where its outputs had a name each (`loader.VAE`
  instead of `vae`).
- **The same workflow.** The module makes the workflow it was written from, up to the ids,
  which `Graph.compile` numbers from 1: the same classes, inputs and titles. A
  title the class would give is left out. `test/recorded/GalleryCode.test.ts` checks this against
  every template in the recorded galleries, whose modules also type-check against the full node
  module and are as oxfmt lays them out.
- **Nodes it cannot check.** A node is written as a call of its class only when the class takes and
  sends exactly what the node holds. Otherwise it is written with `Graph.unchecked("Class", { ... })`, which
  checks nothing, under a comment saying why, and the command prints a line for it on stderr: a
  class the node list lacks, an input the class does not declare (kept, since a node of a class
  that accepts any input, or an older version of the class, may read it), a value or link its type does not take, a required
  input left out, or an input with a default the node leaves out, since the class would send the
  default. `--omit-defaults` writes those last ones as calls too: more of the code is checked, and the
  workflow it makes holds defaults the one it was written from leaves out.
- **What it does not keep.** `_meta` keys other than the title, and the node ids. `Graph` always
  writes a title, so a node without one gets its class's display name.
- **What it refuses.** A link to a node or output the workflow lacks, a list that is not a link and
  a list value that ComfyUI can take for one ("Lists" above), on any input, also one where ComfyUI
  passes over it, since `Graph` sends neither, and nodes that read from each other in a loop:
  `EditorWorkflow.ConversionFailed` lists them all (`WorkflowProblem.describe` words each), and
  the command prints it as JSON and fails with `RpcCli.ProcedureFailed` (tag `to-ts`).

### A node's values as a Schema: `Graph.toSchema`

A form that sets a node's values, or a tool an agent calls with them, needs their schema, and the
generated class already holds it: `Graph.toSchema(Nodes.KSampler.inputs.steps)` is an Effect Schema
of what `steps` takes (an integer from 1 to 10000, its default in the annotations), and
`Graph.toSchema(Nodes.KSampler)` the struct of every value the node takes, keyed by input name,
titled with the class's display name. Decoding with `{ errors: "all" }` gives an issue per field,
each with the input's path, for a form to show beside it. The schema says what the inputs say:

| Input                                                            | Schema                                                                                                            |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `int`, `float`                                                   | a number, an integer for `int`, between `min` and `max` (each optional)                                           |
| `string`, `boolean`                                              | a string, a boolean                                                                                               |
| `combo`                                                          | one of its choices; a `Graph.file()` input (choices the server lists) any string                                  |
| `dynamicCombo`                                                   | `{ [key]: values }` for one of its options, or the key alone when none of the values that option adds is required |
| `link` or `widget` of type `ARRAY`, `BOUNDING_BOXES` or `COLORS` | a list, of strings for `COLORS` and otherwise of any JSON, but not one text and one number                        |
| `widget` of any other type                                       | any JSON, but no list of one text and one number                                                                  |
| `link`, `autogrow`, `dynamicGroup`, `dynamic`, `opaque`          | `Schema.Never`, with a message saying a link or code sets it; the struct leaves it out                            |

An input that is optional, has a default, or may have one (its type is `number | undefined`), is an
optional key. A default is an annotation
(`Schema.toJsonSchemaDocument` writes it as `default`), not filled in on decoding: `Graph`
sends a missing value's default, as ComfyUI's editor does. A key the struct does not name is
dropped, not refused (Effect's default), so a form's own fields do not fail it. A decoded struct is
what a call of the class takes for those inputs, links left to the caller, but for a DynamicCombo option
that adds a required link: the schema takes its key alone, where the call wants the link too. An
`opaque` input takes no value either, as no schema can tell what it would be. A language model that is to
fill in an `ARRAY` has to be told more than that it is a list: give that field a schema of its own, such as
`Schema.Array(PromptElement.PromptElement)` (below). Numbers are checked as `NodeSpec.valueSchema` checks them (both use
`src/internal/numbers.ts`), but from the generated classes rather than the server's definitions,
so it runs offline.

### What goes where in a picture: `PromptElement`

ComfyUI has a node for each model that can be told where things go (`Flux3LayoutPrompt`,
`MOSSImageLayoutPrompt`, `BuildJsonPromptIdeogram`). All three read the same list, one entry for each
thing and its box, and write it into the prompt the way their model was trained on. The nodes that run
FLUX 3 on its maker's servers (`Flux3ImageNode`, `Flux31ImageNode`) read it too. So the library has the
type of an entry, and nothing for each model.

- **Why a schema.** ComfyUI checks no list. "Create Bounding Boxes", where the list comes from in the
  editor, sorts swapped edges, keeps them on the picture, and writes colors in capitals and five at
  most. `PromptElement` refuses what breaks these rules, and a box without a size. The keys have
  descriptions, so that `LanguageModel.generateObject` or a `Tool` tells a model what to fill in, and they
  come out in the order of Ideogram's guide, which its model was trained on.
- **Why the inputs don't ask for it.** Their type is `ARRAY`, and other lists go there too:
  `ConvertArrayToString` writes any list as text, `LayersFromBoundingBoxes` also takes boxes in pixels, and
  to `Flux31ImageNode` a box without a size is a point. So any list of JSON compiles. Declare its items
  with `type`: TypeScript takes no `interface` for JSON.
- **In the editor** a layout node takes its boxes only from another node, so `EditorWorkflow.fromApi`
  refuses one that has them itself. "Create Bounding Boxes" takes the same list as JSON text, from a
  `PrimitiveStringMultiline`, and then the workflow opens. Once it has run, the boxes are on that node's
  canvas, and one that somebody drags there is in the next run's prompt. Only Nodes 2.0 has the canvas
  (all of it tried in ComfyUI 0.48.0).

ComfyUI marks these nodes as experimental: when it changes the list, this type changes with it.

### Validating a workflow, offline and live

Two checks find what ComfyUI would refuse before a workflow is queued, each reporting every
problem at once, node by node, as a `WorkflowProblem` with a sentence for each (`WorkflowProblem.describe`):

- **Offline.** `Graph.validate(workflow, Nodes)` checks any API workflow (one `Graph` made,
  or one exported from the editor) against node classes: the module `comfy codegen` wrote, as
  imported (`generatedFrom` is skipped), or any record of `Graph.node` classes. It is pure: no
  server, no effect, so a test or a build step can run it.
- **Live.** `ComfyPreflight.check(workflow)`, or `checkAll([a, b])` for one report per workflow,
  asks the server through `ComfyClient` for the classes the workflows use, once each
  (`GetObjectInfo` per class, four at a time, as `comfy convert` does), and runs the same check
  over the server's definitions. It asks for the server's class list (`SearchNodes`) only when a
  class is missing, to suggest the nearest by name or title, and for its model folders
  (`ListModelFolders`, `ListModels`) only when a model file is missing, to name the folder it goes
  in. When a class is missing it first reads `GetNodeReplacements`, and checks what ComfyUI makes of
  the workflow before it checks a prompt (`internal/replaceNodes.ts`, which `FakeComfy` runs prompts
  through too): a `T2IAdapterLoader` is checked as the `ControlNetLoader` it becomes. `checkOrFail` and `checkAllOrFail` fail with `PreflightFailed`, which holds every report, to
  `yield*` before `QueuePrompt`. Through a pool's `ComfyClient` a class counts when any backend has
  it; under `PoolRouting.withBackend` it checks one backend.

Both find:

| Problem                                        | What is wrong                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------- |
| `UnknownNodeClass`                             | a class the classes (offline) or the server (live) lack, with the nearest ones        |
| `MissingInput`                                 | a required input neither linked nor given, a default notwithstanding                  |
| `WrongKind`, `NotInteger`                      | a value not of its input's kind (`INT`, `FLOAT`, `STRING`, `BOOLEAN`, a combo)        |
| `BelowMin`, `AboveMax`                         | a number past its bounds                                                              |
| `UnknownChoice`                                | a value not among a combo's choices, with the nearest, or all when there are few      |
| `MalformedLink`                                | a list that is no `[node id, output]`, or a list value that ComfyUI takes for one     |
| `MissingSource`                                | a link to a node the workflow lacks                                                   |
| `MissingOutput`, `TypeMismatch`                | a link to an output the class lacks, or of a type the input does not take             |
| `Loop`                                         | nodes that feed each other                                                            |
| `TooFewCopies`                                 | an Autogrow given fewer copies than the first `min` of a required template            |
| `UnknownOption`                                | a DynamicCombo key none of its options has                                            |
| `TooFewRows`, `TooManyRows`, `UnknownRowInput` | a DynamicGroup short of `min` rows, a row at or past `max`, a name no row's field has |

Only the live check finds `NoOutputNode` (ComfyUI's `prompt_no_outputs`; not reported while a class is unknown, since it may
be the output node), `MissingModel` (a loader's file the server's list lacks, with the nearest and,
when one folder's files are exactly what the list holds, the folder) and `MissingInputFile` (an
input the editor uploads to, `LoadImage`'s image, naming a file not in the input folder). Offline,
a `Graph.file()` input's choices are the server's, so any name passes.

**One check, two descriptions.** `src/internal/validation.ts` describes each input once, as a
`Field`: a link and the types it takes, a number with its bounds, a string, a boolean, a combo
with its choices (when known) and whether they are files, or one of the V3 dynamic inputs with
the fields it expands into. `Graph.validate` makes `Field`s from `Graph.Input`s, `ComfyPreflight`
from `NodeSpec`s, and both call the one `check`, which walks the workflow, expands the dynamic
inputs under ComfyUI's dotted names and finds the loops (`internal/apiGraph.ts`). The one thing the
two decide differently is what a value missing from a combo's list means, so `check` takes it as a
function: offline it is always `UnknownChoice`; live it is a `MissingInputFile` for an upload input,
a `MissingModel` for a list of files (or a name that reads as a file), and otherwise
`UnknownChoice`. A test checks that the two report the same over the fixture classes, generated from
the same definitions the fake server serves.

`Template.make` runs it too, on the nodes that its output nodes read from, and `Template.apply` checks
each value it is given with `valueProblem`, in the same file. `EditorWorkflow.fromApi` and
`GraphCodegen` take links from `linkProblems` there: lists that are no link, links to a node or an
output that is not there, and loops, on every input of a node, also those its class does not declare.
`Template.make` takes only the links to an output that is not there from it.

**Against ComfyUI.** Checked against ComfyUI 0.46.4 (`execution.py`: `validate_inputs`,
`validate_prompt`; `comfy_execution/validation.py`: `validate_node_input`; `comfy_api/latest/_io.py`:
the dynamic inputs). Every prompt the recorded scenarios ran passes both checks, and each prompt
ComfyUI refused fails with what ComfyUI said (`test/recorded/GalleryProblems.test.ts`,
`test/ComfyPreflight.test.ts`). The checks follow ComfyUI's rules where they can see them:
link types match as `validate_node_input` decides without `strict` (the same type, `*` on either
side, or two comma-separated lists sharing a type), bounds and choices as `validate_inputs` checks
them, a value under `{ "__value__": ... }` unwrapped first, a list of choices taken for a combo,
a DynamicGroup's rows counted and indexed as `_io.py` does, and a name the class does not declare,
or a value given to an input that takes links, not checked. They differ here:

- **Stricter: every node.** ComfyUI checks only the nodes its output nodes read from, and queues a
  workflow when one output node passes, reporting the others. These check every node, so a node
  left unconnected beside the graph is reported (`Template.make` follows ComfyUI here).
- **Stricter: kinds.** ComfyUI converts a value with Python's `int`, `float`, `str` or `bool`
  before its checks, so `"20"` passes as an `INT` and `2.5` becomes `2`. These take only a value
  of the input's kind.
- **Stricter: what goes wrong as it runs.** ComfyUI queues a workflow with a list value that it then takes
  for a link ("Lists" above), and one with a link to a node that is not there on an input that the class does
  not declare, which ends its worker. These report both.
- **Stricter: a DynamicCombo's key.** ComfyUI expands an option only when it finds its key, and
  otherwise checks none of its inputs and queues the node, which then fails when it runs (the
  recording's `source_stats: "nope"`). These report the key.
- **Stricter: MatchType.** `NodeSpec` reads a `COMFY_MATCHTYPE_V3` input as a link of the types its
  template allows, as the editor does; ComfyUI takes any link there and leaves it to the editor.
- **Looser offline: what the classes leave out.** Whether a class is an output node and a file
  input's choices are not in the generated classes, and one generated before 0.0.12 does not say that
  a combo takes several choices (`multiselect`), so offline a workflow with no output node, a missing
  file and a list given to a single-choice combo pass.
- **Stricter offline: classes generated before 0.0.12.** They do not say that an input shown as one
  widget takes links of other types too (`FLOAT,INT` drawn as `FLOAT`), so an `INT` link there is
  reported until the module is written again.
- **Either way: a class's own check.** A class whose `VALIDATE_INPUTS` (V1) or `validate_inputs`
  (V3) takes an input skips ComfyUI's checks of it, and one that takes `input_types` skips its link
  types. The server's definitions do not say which, so these check such an input as any other and
  may refuse what the class takes, except for those of ComfyUI's own classes that `NodeSpec` knows
  (`unlisted`). For an upload input, and `LoadLatent`'s, they do as `LoadImage` does: a name in a
  folder under the input folder (`pets/cat.png`) or annotated as another folder's
  (`ComfyUI_00001_.png [output]`, `[temp]`) passes, since the input folder's list holds only its
  own files. So does one of a kind that ComfyUI leaves out of the list: any 3D model, since it lists
  those in `input/3d` alone, and a sound or a film whose ending Python has no type for on a system
  without a list of them (`.flac`, `.mkv`), unless the list holds another with that ending.
- **Either way: a custom `*`.** A custom node's type that matches others by overriding Python's
  `__ne__` (the old "any type" trick) matches only itself and `*` here.

`test/recorded/__snapshots__/gallery-problems-<version>.txt` records what the offline check finds in each
gallery template, as the editor converts it, against that version's generated classes: mostly
model files and backends a CPU-only server without models does not list, nodes no output reads from, and widget values the editor gave to the next widget
when a template was out of step with its class.

`Template.make` is the third check, of a workflow as a template: it reads the names and settings
a template adds, checks only what a run reads, finds a misspelled input name (which ComfyUI and
these checks ignore), and does not check link types.

### Not built yet: `effect-comfy/nodes`

Types for ComfyUI's core nodes were to ship as the subpath `effect-comfy/nodes`, generated by the
same command against a pinned ComfyUI version. That needs a real `/object_info` from a stock
ComfyUI, and the licence question under "Still to check" settled first. Until then, generate the
core nodes too.

## Layer 3: saved workflows

### Procedures over user data

| Procedure        | Route                                              | Annotation  | Errors                                    |
| ---------------- | -------------------------------------------------- | ----------- | ----------------------------------------- |
| `ListWorkflows`  | `GET /api/v2/userdata?path=workflows`              | readonly    | `ComfyRequestError`                       |
| `GetWorkflow`    | `GET /api/userdata/workflows%2F{path}`             | readonly    | `WorkflowNotFound`                        |
| `SaveWorkflow`   | `POST /api/userdata/workflows%2F{path}?overwrite=` | destructive | `WorkflowExists`, `PromptValidationError` |
| `MoveWorkflow`   | `POST /api/userdata/.../move/...?overwrite=`       | destructive | `WorkflowNotFound`, `WorkflowExists`      |
| `DeleteWorkflow` | `DELETE /api/userdata/workflows%2F{path}`          | destructive | `WorkflowNotFound`                        |

- Paths are relative to `workflows/` and encoded as one segment (`/` as `%2F`, `%` as `%25`).
  `WorkflowPath` refuses `..`, absolute paths, files other than `.json`, and hidden files and
  folders before anything is sent, so the error is ours and typed and the editor's own files
  (its bookmarks in `.index.json`) are out of reach. `ListWorkflows` lists only paths it accepts.
- `SaveWorkflow` and `MoveWorkflow` default to `overwrite: false`, where ComfyUI defaults to
  `true`. Both are marked destructive because `overwrite: true` replaces a file; an MCP
  annotation covers the whole tool, not one call. ComfyUI makes missing folders.
- `GetWorkflow` returns the editor format, decoded with a loose `EditorWorkflow` schema
  (versions 0.4 and 1, unknown keys kept), and `SaveWorkflow` sends it back as JSON.
- These are about workflows, not a general user-data API: the editor keeps settings and other
  files in the same folder, and an agent with a `DeleteUserData` tool could remove them.
- For `--multi-user` servers, `ComfyConnection.layer` takes an optional `user` and sends it as the
  `comfy-user` header with every request (ComfyUI reads it only on user-data routes); the CLI
  reads it from `COMFYUI_USER`.

### Converting the editor format to the API format

Running a saved workflow, a gallery template or an editor-format file needs what the editor's
`graphToPrompt` does, without a browser. It is a pure function:

```ts
EditorWorkflow.toApi(editor, specs): Effect<ApiWorkflow, ConversionFailed>
```

It needs `NodeSpec`s for every class in the file, and:

1. **Widget order.** Widgets are the inputs that have a widget and no `forceInput`, in
   `input_order` order (required, then optional). The editor finds an input's widget by its
   `widgetType`, else its type: the value types' own, or one of the editor's for its own types
   (`COLOR`, `CURVE`, `PAINTER`, `BOUNDING_BOX`, ...), which look like links in `/object_info`.
   A `socketless` input of a type it does not know is taken to be a widget too. `widgets_values`
   follows that order, with extra entries the prompt never contains: one after an `INT` or
   `FLOAT` with `control_after_generate` (and after an `INT` named `seed` or `noise_seed`), two
   after a combo with `control_after_generate`, a bounding box's four fields after it, and none
   for widgets that only show something (`IMAGECOMPARE`, `RESOLUTION_PREVIEW`). A DynamicCombo's
   value is followed by the widgets of the option it holds (`format.codec`), then by what stays of
   the option it starts with: the editor makes the node with that option and swaps its widgets when
   it reads the value, but not the controls, filters and box fields beside them, whose names are
   not under the input (`dynamicWidgets.ts`). `fromApi` saves values for those too, or the editor
   would give them the next inputs'. A DynamicGroup
   saves how many rows it holds, which it never sends, then each row's fields (`loras.0.strength`):
   at least `min` rows, `min` for a count that is not a number. Some widgets send
   something other than what they hold: `IMAGECOMPARE` sends `["", ""]`, `CAMERA_ANGLE_VIEW` and
   the upload buttons nothing, a 3D view `""`, and a recording (`AUDIO_RECORD`) `""`, since a
   saved workflow holds none. After all the class's inputs come the widgets the editor's
   extensions add, which `input_order` does not list: an `upload` button when a required input is
   a combo that uploads an image or a video, or is an `audio` that uploads audio (so LoadImage
   saves `["cat.png", "image"]`), the 3D view of `Preview3D` and `SaveGLB`, and a CustomCombo's
   index and options. Like the editor, the converter skips saved values past the widgets of one of
   ComfyUI's classes, such as those of widgets an older editor drew; for a custom node's class it
   skips only `null`s, since its script can add widgets that hold values before others, and the texts
   that a node without widgets of its own was showing (`ShowText`), which it does not send.
   Editors before 1.16 saved a value for an input with `forceInput` too, in its place. The converter
   leaves those out when there are as many values as such inputs and widgets together, as the
   editor does (`migrateWidgetsValues`); a class with a DynamicCombo or a DynamicGroup is newer than
   they are. A text saved for a number or a switch becomes one (`"20"`, `"false"`), as the editor
   makes it when it opens the file (`restoredWidgetValue.ts`): ComfyUI would take `"false"` for true.
   A value that such a script's widget saved by name is sent under that name, as the editor sends
   it, though the class does not declare it: the rows of a LoRA list (`lora_1`), the settings of a
   video format (`crf`). Which of them the class reads, only ComfyUI knows, and it ignores the
   others. What a script sends instead of the value it saved is in no file.
   A node that saved `widgets_values_named` is read by name instead, and a widget it does not name
   starts at its default; a subgraph instance's values go by its inputs' names, and a
   PrimitiveNode's by `value`. This is the editor's setting `Comfy.Workflow.NamedValuesRestore`, on
   by default in ComfyUI 0.48. The editor of 0.46 reads by position: provide `false` for
   `EditorWorkflow.NamedValuesRestore` to convert as it does, using the names only when the
   positions do not fit or there is no list. On the 0.48 gallery, reading by position differs from
   the editor on 29 templates and reading by name on 2, where the editor drops a link the file has.
   A `widgets_values` object is read by name too, as VideoHelperSuite's nodes save theirs, unless it
   holds only a list's indices and their `length` (a widget can be called `length`).
2. **Links.** A linked input becomes `[originId, originSlot]`, overriding the widget value.
   A missing input slot doesn't mean there is no widget: the editor drops unlinked widget slots
   when it serializes. An input follows the link it names only when the link list has that link end
   there, as in the editor. A link that only the list names is not followed, although ComfyUI
   0.48's editor connects it: the node itself says that the input is not linked. One that ends at a
   subgraph instance is, by its slot number, since such a node has the inputs of its subgraph.
3. **Virtual nodes.** Nodes that only exist in the editor go through a registry of handlers (below):
   `Reroute` is followed through its input, `PrimitiveNode`'s value is pushed into the widgets it
   is linked to, `Note` and `MarkdownNote` are skipped. Native reroutes are drawing only. Like the
   editor (`applyFirstWidgetValueToGraph`), a `PrimitiveNode` pushes its value no further: a socket
   without a widget takes nothing from it, and an input it reaches through a Reroute, a bypassed
   node or a subgraph's input keeps its own widget's value.
4. **Modes.** Drop muted nodes (mode 2); their consumers lose that input. Drop bypassed nodes
   (mode 4) and rewire each consumer to the bypassed node's input of the same slot if the types
   match, else the first exact type match, else the first compatible one. The slots are those of the
   node as the editor (1.61.13) opens it, every input of its class in order: an exported file leaves
   out the widgets that nothing is linked to. If the input found is not linked, the consumer loses
   its own. Behind it, the type to match is that input's; and for an input that reads the input of
   the subgraph around, it is the type of the subgraph's. Two editor-only classes are read whatever
   their mode: a `PrimitiveNode` has pushed its value into its widgets before the editor reads any
   link (`applyToGraph` runs on every virtual node), and KJNodes' `GetNode` reports a bypassed one
   as active while the editor queues (`get mode` in its `setgetnodes.js`), since it has no input to
   pass on.
5. **Subgraphs.** Expand instances recursively; inner node ids become the path joined with `:`
   (`"12:5"`). A subgraph input that feeds an inner widget, or the widget a nested instance shows,
   shows as a widget on the instance (`SubgraphNode._resolveInputWidget` promotes the first such
   widget, in the order of the input's `linkIds`). When the instance's input is not linked, every
   inner input the subgraph input feeds, widget or socket, takes that widget's value: the one the
   instance saved, or else the one the nested instance saved, or else the inner widget's own. An
   instance saves one per such input, in order, unless it saved them by name; a value it once had no
   input for and set aside (`properties.proxyWidgetErrorQuarantine`) comes before the one in order.
   The editor sends it as it is, without the rewrites it makes to the inner widget's own value when it
   queues (`ExecutableNodeDTO.resolveInput`).

   The inner widgets that an instance lists (`properties.proxyWidgets`) get inputs of the subgraph as
   the editor opens the file (`flushProxyWidgetMigration`), innermost definitions first, so every
   other instance has them too. A widget that an input shows already only gives that input its value.
   A `PrimitiveNode`'s gets one input, called by the node's title, for all the widgets it feeds, when
   they are alike: numbers with the same limits, or both texts of several lines. When they are not,
   the node goes on giving them its own value. An entry for a node or a widget that is not there is
   dropped.

   An input that feeds a DynamicCombo, or a list that grows (an Autogrow), unfolds on the instance: the
   instance holds an option of its own, starts at the one the inner node holds, and has the inputs of
   that option (`model.width`), or items of its own (`images.image_1`), after it. The inner nodes have
   none then, and each that the input feeds takes the instance's. While something inside the subgraph
   is linked to an input of the option, all of them stay on the inner node. The editor itself loses some
   of this, which `toApi` keeps: of an instance in another subgraph's instance it sends the option
   without its inputs, and of a list with several links it links only the first when it opens the file
   again.

   On load the editor makes node ids unique across the root graph and every definition
   (`normalizeSubgraphDefinitions`): the first definition of an id wins, the first of the nodes
   sharing an id inside one wins, and an inner node whose id is taken gets the next free id after
   `last_node_id` (or a version 1 file's `state.lastNodeId`). Of the nodes sharing an id in the root
   graph the first keeps it, with the links that name it, and the others get new ones the same way,
   after the definitions' (`LGraph.add`); a node further on whose id was given out like that gets a
   new one too, and its links go with it. A muted or bypassed instance in the root graph is left out
   with its inside; one nested in a subgraph still has its inside queued
   (`SubgraphNode.getInnerNodes` ignores the mode), while its consumers read past it. A subgraph
   that contains itself is refused, as the editor fails to queue it.

6. **Values.** Wrap list values as `{ "__value__": [...] }`. Titles go to `_meta.title`, falling
   back to the class's display name. A `dynamicPrompts` string goes as the editor's
   `processDynamicPrompt` makes it: comments (`//` to the end of the line, `/* */`) dropped, a
   `{a}` of one option replaced by it, and `\{`, `\}`, `\|` unescaped. A `filename_prefix` goes as
   saved, except on the classes the editor fills patterns in for (`saveImageExtraOutput.ts`:
   SaveImage, SaveVideo, SaveAudio and the other save classes), where `%date:…%` and
   `%Node.widget%` are refused; ComfyUI fills in `%year%`, `%width%` and the like itself.

Not supported in the first version, each reported by name:

- legacy group nodes (`workflow>name`): the editor converts them to subgraphs on load, so opening
  and saving the workflow fixes it. A definition in `extra.groupNodes` that no node uses is fine;
- values the editor computes at queue time: a `{a|b}` choice in a `dynamicPrompts` string, which
  it makes at random, `%date:…%` (the time) and `%Node.widget%` (another node's widget value)
  patterns in a save class's `filename_prefix`, or in the text of a `PrimitiveNode` whose property
  `Run widget replace on values` is on, Load3D's render of its 3D viewer, and
  WebcamCapture's picture. A `%Node.widget%` pattern is refused whether or not a node goes by that
  name, since the editor gives nodes titles a workflow does not save.

**Virtual node handlers.** A handler says how one editor-only class resolves: which input an output
reads from, or that the node disappears. The handlers are a `Context.Reference` with the built-ins
as its default (Reroute, PrimitiveNode, Note, MarkdownNote, and KJNodes' `GetNode` and `SetNode`,
which pair by their name widget), so a caller adds one for another custom node by providing a
layer, not by editing the converter. A handler wins over a server class of the same name, as in
the editor, which registers its own classes after the server's. A handler gets the nodes of its
node's graph; when it answers `Unresolved` in a subgraph, it is asked again with those of the graph
around it, and so on outward, since the editor's `GetNode` finds a `SetNode` there too. A class that
is neither on the server nor in the registry still fails by name.

`ConversionFailed` lists every unsupported node with its id, title and reason. comfy-cli's
converter logs and skips nodes it can't convert, and the result then fails or, worse, runs a
different graph; we refuse instead.

**Testing.** Pairs of workflows, one in each format, covering each case above (control widgets,
upload, Primitive, Reroute, mute, bypass, subgraph, nested subgraph, version 1 links,
`widgets_values_named`), converted against the committed `/object_info` fixture and compared, plus
one test per refusal. The pairs in `Samples` (`effect-comfy/testing`) are written by hand from the editor's
behaviour; replacing them with Save and Export (API) of the same graphs from a real ComfyUI is
still to do. The frontend's code and test fixtures are GPL-3.0 and comfy-cli's converter is GPL
too, so we implement from their behaviour and make our own fixtures, without copying.

With the converter, `TemplateSource.Saved` and `TemplateSource.Gallery` work, and `comfy run`
accepts editor-format files. The gallery is `GET /templates/index.json` and `/templates/{name}.json`
(ComfyUI's own), plus `GET /api/workflow_templates` and `/api/workflow_templates/{module}/{name}.json`
(custom nodes' examples), all in the editor format. A `ListTemplates` procedure lists both; a
server without the templates package has an empty gallery.

### Searching the gallery

ComfyUI 0.48 comes with 747 templates, which `ListTemplates` gives as 350 KB of JSON: too much to put in
front of a model to find one. `SearchTemplates` gives the ten that fit a few words best, in 5 KB. It ranks
what the server says in the answers above and has no data of its own, so it knows the templates of
whatever version it asks. A pool ranks the galleries of its backends as one.

- **What it searches:** a template's title, description, name, tags and models. An example of a custom
  node has only its own name and the node's, so it is found by these alone.
- **How it ranks:** a word of the request counts for more the fewer templates have it, short forms such as
  `i2v` are spelled out, and of templates that fit about as well the most used go first.
  `src/internal/templateSearch.ts` has the details.
- **What costs money:** 468 of the 747 use ComfyUI's partner nodes, which run a company's paid API.
  `apiNodes` marks them, and `localOnly` leaves them out. ComfyUI says so with `openSource: false`
  (`OpenSource` in older versions), or, for a template without that field, by a name that starts with
  `api_`.

It was tried on 210 requests, all written by Claude, that the gallery of 0.48 has a template for. The table
counts those with a right template in the first place, the first three, five or ten:

| Requests                                                                      | First | In 3 | In 5 | In 10 |
| ----------------------------------------------------------------------------- | ----- | ---- | ---- | ----- |
| 55 of a few words                                                             | 39    | 49   | 51   | 52    |
| 35 sentences, as from someone who knows no models                             | 7     | 14   | 16   | 24    |
| The same 35, in a few words that Claude made of each                          | 24    | 29   | 29   | 32    |
| 120 from the description of one template each, with no other counted as right | 54    | 71   | 78   | 84    |

So a whole sentence finds much less than the few words `query` asks for, and a caller with a model
should let it choose them. Claude Sonnet, given the tool for those 35 and free to search again, picked a
right template for each, in 2.5 searches on average.

In the first three rows, what counts as right was graded by Claude, for 1,875 pairs of a request and a
template, without knowing how each was found. A template without a grade counts as wrong. A list of other
names for each task, the tasks read from a template's nodes, and other weights were tried too, and found
no more. `test/recorded/TemplateSearch.test.ts` holds 18 usual requests to the tags ComfyUI gives its
templates, for each recorded gallery.

### What to link to a node

`SuggestNodes` answers what the editor's menu answers when a link is dropped on the canvas: which of the
server's classes take an output of a node, or give what one of its inputs takes, and which input or output
of theirs to link. Hundreds of classes take an `IMAGE`, so the order is what matters.
`NodeSuggestions.forOutput` and `forInput` (`effect-comfy/workflow`) answer it from node specs you already
have, without a server. They take the counts to rank by as their last argument: `defaultLinks` loads the
library's own, a table of your own will do too, and `{}` ranks by the types alone:

```ts
const links = yield * NodeSuggestions.defaultLinks
const after = NodeSuggestions.forOutput(specs, sampler, 0, links)
```

- **How it ranks:** first come the classes that other workflows link to this very output or input, by how
  many do (`seen`). Then, for a custom node, the classes of its own pack that take or give this very type,
  and after them the classes that are linked the most, to whatever class.
  `src/workflow/internal/nodeRanking.ts` has the details.
- **What it counts:** `src/workflow/internal/nodeLinks.ts` says how many of ComfyUI 0.48's 747 templates and
  of 398 much used custom node packs link one class's output to another's input. A pack counts once,
  however many examples it has, and a link that only one template or pack has is left out. The links are
  those of the prompt that `toApi` makes of a workflow, so they go past reroutes and through subgraphs. The
  copies of a list that grows count as its first (`images.image3` as `images.image0`). The file holds class
  names, output numbers, input names and counts, and nothing else of the workflows.
  `bun run node-links:update` makes it again, from the newest recording and from the commits in
  `scripts/node-links/packs.json`, and says which workflows it could not read.
- **What it leaves out:** deprecated classes, and, unless the call names them, inputs with a widget, which
  have a value already, and those whose class says that they are no socket (`socketless`). `apiNode` marks
  ComfyUI's partner nodes, which cost money, and `localOnly` leaves them out.
- **In a pool,** the first backend that has the class, and the input or output asked for, answers from its
  own classes alone, since a prompt runs on one backend.
- **What it weighs:** the counts are a file of their own, 113 KB in a bundle, 24 KB compressed. A page that
  calls ComfyUI itself (`ComfyClient.layer`) loads it the first time it asks for suggestions, as Node does.
  When it can't be loaded, `SuggestNodes` goes on by the types alone and says so in the log, and
  `defaultLinks` fails with `LinksNotLoaded`. A page that only calls a host (`ComfyClient.layerRemote`)
  never loads it. A bundler that is told to make one file puts the counts in there.

It was tried on the links of real workflows: given the node at one end, does it find the class at the other?
The counts were made anew for every workflow, without the template or pack it comes from and without any
other that has a variant of it. The table says how often the right class came first, or among the first five
or twenty. In brackets is the same for the classes of that very type in the server's order, of which the
editor's menu offers the first few:

| Workflows                             | Looked for           | Links | First     | In 5      | In 20     |
| ------------------------------------- | -------------------- | ----- | --------- | --------- | --------- |
| 589 of ComfyUI's templates            | what takes an output | 5,836 | 42% (16%) | 69% (31%) | 83% (46%) |
|                                       | what gives an input  | 5,809 | 48% (20%) | 77% (45%) | 87% (62%) |
| 421 of the packs' examples            | what takes an output | 6,684 | 25% (11%) | 45% (22%) | 59% (28%) |
|                                       | what gives an input  | 6,671 | 31% (20%) | 51% (39%) | 64% (49%) |
| 309 that people shared, never counted | what takes an output | 5,632 | 36% (16%) | 58% (30%) | 72% (37%) |
|                                       | what gives an input  | 5,627 | 41% (26%) | 66% (43%) | 78% (55%) |

When it has the right class, it also names the right input or output of it, in 93 to 99% of the cases.

**It hardly makes a model choose better.** For 120 of these links, Claude Haiku 5.5 and Claude Sonnet 5.6
were shown the workflow so far and asked for the class. With the suggestions the first they named was right
for 38% and 43%, without them for 33% and 42%, and chance alone can make 9 points of difference. (They may
also know these public workflows by heart, and the suggestions were those of an earlier version, about a
point behind.) What the suggestions do for a model is keep it to classes that the server has and that take
the link: 98 to 99% of all that it named, against 83 to 84% without them.

Tried too, and left out: counting the templates of the server that is asked (found less), weights fitted to
the counts (no better), what else is on the canvas (at most 2 points), putting classes of the same ComfyUI
module first (worse), and preferring inputs that their class requires (no better).
`test/recorded/NodeSuggestions.test.ts` holds the usual links of each recorded ComfyUI.

### Writing values back into a saved workflow

`EditorWorkflow.withValues(editor, workflow, specs)` is the other way for values alone: `workflow` is
what `toApi` gave for this file with other values for some inputs, and the result is the file with
those values in the widgets they are read from.

- The widget is the node's own, or the one that counts in its place: that of the subgraph's node around
  it, or of the PrimitiveNode that feeds it (whose value the editor also writes into the widget it
  feeds). A subgraph's value can be in four places, by name, by position, in the order of an older
  editor's `proxyWidgets`, and in `proxyWidgetErrorQuarantine`, which counts first.
- A value goes back in the form the widget holds: a text with its braces escaped where the editor
  expands dynamic prompts, a list without its `__value__`.
- It writes to every form the node saved, and to the place the reader takes it from. Names and
  positions disagree when the class has gained a widget since the save.
- It then converts the result and compares it with `workflow`, so it fails with a `ConversionFailed`
  rather than give a file that sends something else. That is the case for one saved value that feeds
  two inputs of which one changed, for another node or link, and for a text the editor cannot send.

`test/recorded/Gallery.test.ts` gives every template of the recorded galleries other values.

### Converting the API format to the editor format

The reverse, for a workflow written with `Graph`, taken from a prompt ComfyUI ran or read from
a PNG's `prompt` chunk, to open in the editor or save with `SaveWorkflow`:

```ts
EditorWorkflow.fromApi(workflow, specs, { controlMode?, nodeIds?, unplaceable? }): Effect<EditorWorkflow, ConversionFailed>
```

It writes widgets with the tables `toApi` reads them with, so the two cannot drift, and
`toApi(fromApi(api))` gives `api` back but for the changes below.

1. **Node ids.** A node keeps an id that is a whole number written plainly (`"12"`). Any other
   (`"sampler"`, `"012"`, a subgraph's `"12:5"`) gets the next free number after the largest kept,
   in the workflow's key order, which puts the keys that are whole numbers first; links follow.
   `toApi` gives such a node back under its new number. `last_node_id` is the largest id. With
   `nodeIds: "keep"` such a node keeps its id instead, as when the editor opens a workflow in the API
   format itself (`loadApiJson`): `"12:5"` becomes `"12_5"`, with another `_` while that is taken.
   `comfy draw` lays a job out that way, since the job's outputs and errors name its nodes by those ids.
2. **Widgets.** `widgets_values` holds an entry for each widget the editor draws for the node's
   class and the values it holds, in the order the editor builds them (1 in the conversion
   above), with the entries the prompt never contains: each "control after generate" choice saved
   as `controlMode` (`fixed` unless given, so the editor runs the seed it holds) and a combo's
   filter (`""`) after it, an upload button's `"image"` (or `""` for audio), a bounding box's four
   fields, a 3D view's `""`, Load3D's buttons, a CustomCombo's index, worked out from its choice
   and options, and a DynamicGroup's row count, read from the rows the prompt names
   (`loras.1.strength` makes two). A list goes in unwrapped from `{ "__value__": [...] }`. A
   `dynamicPrompts` string is escaped so that `processDynamicPrompt` gives it back: `{`, `}` and
   `|` with a backslash, and each `/` as the one-option choice `{/}`, so that no `//` or `/*`
   starts a comment. A DynamicCombo's option and the rows of a DynamicGroup decide which widgets
   follow, as when `toApi` reads them. A widget the prompt leaves out starts at the editor's
   default for it, which `toApi` then sends: `sharpen: false` comes back on an `ImageScaleBy`
   built without it. `widgets_values_named` is not written: the editor reads the
   list of a node without it by position.
3. **Sockets and links.** A node has the sockets the editor gives a new node of its class
   (`litegraphService.addInputs`), in its order, that of the class's inputs, each followed by those
   that its DynamicCombo option or DynamicGroup rows add, where `dynamicWidgets.ts` inserts them.
   An older one (1.59.6) puts those of the inputs without a widget first; each finds a saved socket
   by its name, whatever the order. An
   Autogrow shows its copies up to the one after the last linked, or up to `min`, each labelled with
   its name in the Autogrow (`image0`, `a`). A linked input's socket holds the link; a widget's socket
   names its widget. Files the editor saved often lack the unlinked widgets' sockets (2 in the
   conversion above), and the editor reads both. Each link is in `links` as
   `[id, origin, originSlot, target, targetSlot, type]`, numbered in the order of the nodes and
   their sockets, and in its origin's `outputs[slot].links`; an output with no link has
   `links: null`.
4. **Titles and packs.** `_meta.title` is the node's title unless it is the class's display name.
   `_meta`'s `cnr_id`, `aux_id` and `ver` go to the node's `properties`, where the editor keeps
   them and `graphToPrompt` reads them, beside `"Node name for S&R"`. Other keys of a node or its
   `_meta` are not kept.
5. **Layout.** A node at depth _d_ (the longest chain of links from a node that reads none) is in
   column _d_, at `x = 400 d`; down a column, nodes follow the workflow's order, each 60 below the one
   above, which leaves room for the 30 of the title bar the editor draws above a node's position.
   Each is 320 wide and as tall as `LGraphNode.computeSize` makes it: 20 for each row of sockets
   (the larger of the sockets without a widget and the outputs, at least one), 24 for each widget
   entry, 96 for a text box, and 6 more, or 14 with widgets. `order` follows the columns. There is
   no saved view (`extra.ds`), so the editor fits its view to the nodes. The same workflow always
   gives the same file.

It refuses what the editor cannot hold as given, every case at once in one `ConversionFailed`: a
class the specs lack (`UnknownNodeClass`) or that is one of `VirtualNodes`', which the editor
replaces with its own (`EditorOnlyClass`); a list that is no link, a link to a node or output that
is not there, and a loop (`MalformedLink`, `MissingSource`, `MissingOutput`, `Loop`, which
`Template.make` reports too); an input the node does not have, or that its option or rows do not add
(`UnknownInput`); and `Unplaceable`: a value for an input that is only a socket, a link to a widget
without a socket (an upload button, a DynamicGroup's count) or to a DynamicCombo, whose options
ComfyUI matches no link to, or a value other than the one the
editor sends for a widget of its own (a 3D view's `image`, a CustomCombo's `index`) or for one it
never sends. Like `toApi`, it refuses values the editor makes when it queues (`QueueTimeValue`):
`%date:…%` and `%Node.widget%` in a save class's `filename_prefix`, a dynamic prompt with a
backslash before `{`, or at its end, which the editor cannot send, and an unlinked webcam or Load3D
scene. A default it would rewrite is saved so that it sends it, or refused the same way.

With `unplaceable: "drop"` it leaves out an input that the editor has no place for, as the editor
does when it opens the API format itself, and a text that the editor rewrites stays as it is. Only the
classes and a loop are refused then. `comfy draw` lays a workflow out that way, and says what it left
out.

Not done:

- A value for an input that is only a socket (a `*` input, a Switch's lazy input, an Autogrow
  copy) is refused. The editor sends one only from a widget a subgraph shows on its instance, and
  `fromApi` makes no subgraphs or groups. Link the input to a node that outputs the value, such as
  `PrimitiveInt`, instead. Ten templates of the gallery do this, in both recorded versions.
- The editor's own Load of an API-format file (`app.loadApiJson`) differs: it keeps an id that is
  not a number as a string (and `12:5` as `12_5`), sets each widget to the value as sent, so a
  dynamic prompt's `{`, `}` or `//` is read again as syntax when it queues, leaves each control at
  the editor's default (usually `randomize`), and lays the nodes out with LiteGraph's `arrange`.

**Testing.** `test/workflow/FromApi.test.ts` checks each case above, and the file the editor
needs field by field. `test/recorded/RoundTrip.test.ts` converts every gallery template that
`toApi` converts, back with `fromApi`, through `EditorWorkflow.decode` and `toApi` again, and
reports in `__snapshots__/round-trip-<version>.txt` each template that does not come back the same,
renumbered as above: on 0.48.0, 729 of 739 come back the same and ten are refused, each with its
reason (on 0.46.4, 688 of 698). `Properties.test.ts` checks that any workflow over the fixture's classes either
converts, keeping every input, or is refused without dying, and that any dynamic prompt the editor
can send comes back as it is.

### Template settings in saved workflows

The editor keeps unknown keys under `extra`, so a saved workflow carries its settings as
`extra["effect-comfy"]` and needs no file beside it. Whether the editor keeps that key through a load
and save needs checking in a real editor **(inferred from the schema's `passthrough`)**.

## Something other than a workflow

A caller may pass the wrong one of the two formats, the body of a `/prompt` request, or a file that is no
workflow at all. The schemas of the two formats (`ApiWorkflow.ApiWorkflow`, `EditorWorkflow.EditorWorkflow`
and `Workflow.Workflow` for either) refuse it with a message that says which it is and what to do, and so
does every call that takes a workflow:

- The call fails with a `PromptValidationError` whose `errorType` is `invalid_workflow`, before ComfyUI is
  asked for anything. ComfyUI itself answers an editor-format workflow with a bare 500.
- `src/internal/checkWorkflow.ts` makes the check where a call is handled, by one connection or by a pool.
  The payload's own schema takes any value: `effect/rpc` dies of a payload that doesn't fit, which a caller
  cannot catch and which says only that validation failed. A pool passes a call on without a second check.
- The messages hold no text of the workflow, since they may be logged.
- A node must have a `class_type` and `inputs`, which may be empty. A workflow of no nodes passes: ComfyUI
  says itself that it has no outputs.

`Workflow.fromBytes` reads either format from a file or from a PNG that ComfyUI saved, and `Workflow.fromJson`
from text. They fail with `Workflow.InvalidWorkflow`, whose message is the same.

## Reading and editing an API workflow

Code that builds a workflow, or receives one, reads and changes it before it runs: the test that
checks a built graph, the tool that sets a seed, the console that shows what changed between two
runs. `ApiWorkflow` holds that next to the format's schemas, as pure functions over an
`ApiWorkflow`. None changes the workflow it is given, and each keeps the workflow's order.

```ts
ApiWorkflow.findNodes(workflow, { classType: "KSampler" }) // [id, node] pairs; a title, or a function, works too
ApiWorkflow.findSingle(workflow, { title: "Positive" }) // Result<[id, node], SingleNodeNotFound>
ApiWorkflow.followLink(workflow, node.inputs["model"]) // Option<{ id, node, slot }>
ApiWorkflow.prune(workflow, [Graph.nodeId(save)]) // Result<ApiWorkflow, UnknownNodes>
ApiWorkflow.patch(workflow, { "3": { inputs: { seed: 5, denoise: undefined }, title: "Sampler" } })
ApiWorkflow.diff(before, after) // { paired, changed, added, removed }
```

- **Failures a caller causes are typed.** `findSingle` fails with the ids its filter kept when it
  keeps none or several, so "the sampler" of a workflow is never a guess. `prune` and `patch` fail
  with `UnknownNodes` when they name a node the workflow lacks, rather than keeping less than asked
  or changing nothing. They return a `Result`, which `Result.gen` composes and `Effect.fromResult`
  makes an effect.
- **Adding nodes is `Graph.build`'s,** with its `onto` option (Layer 2), which writes the links with
  their types checked. These functions change what is there.
- **`prune` keeps what ComfyUI would run** for the nodes kept: the nodes they read from, through any
  number of links (`partial_execution_targets` does the same on the server). Build one large
  workflow, then keep the outputs a run wants.
- **`patch` writes values as `Graph` does.** ComfyUI reads any list as a link, so an
  `[id, slot]` pair is set as a link and any other list is sent as `{ "__value__": [...] }`. An
  input given as `undefined` is removed, and a set input keeps its place.
- **`diff` pairs nodes by what they are, not by id,** so a workflow renumbered, or built with
  `ids: "semantic"` or `"content"`, is unchanged. Each node gets two signatures, computed in the
  order links run: its class, title and values with what it reads from (`up`), and with what reads
  it (`down`). Nodes equal both ways pair first, then nodes equal upstream, in order; then nodes
  whose title is unique in both workflows; then each node left, the nodes it reads from first, with
  the node of its class whose links differ least, then its values, then what reads it. A link is
  unchanged when it reads the same output of the paired node, whatever its id. A loop, which
  ComfyUI refuses, is paired by the classes of the nodes in it, so it cannot hang the diff, and a
  link to one of its nodes is unchanged only when it reads the node paired with.
  `Diff` is a `Schema`, so a diff crosses an RPC as it is.

The test against the recorded template gallery checks the promise that matters: every template the
editor converts is unchanged when renumbered, and changing any one number in it, then renumbering
it, gives exactly that one change. The pairing is a heuristic past that: nodes that are alike in
every way the diff reads (two identical loaders read by identical nodes) pair in order, so which of
them a change is reported on can differ from which one was edited, though the number of changes
does not.

## Recommended build order

1. **`NodeSpec` and the template core.** The decoder, parameter schemas, address resolution,
   `describe` and `apply`, all pure, tested against a committed `/object_info` fixture. Widen
   `NodeDefinition` to the fields above. Done.
2. **Templates everywhere.** `DescribeTemplate` and `RunTemplate` with the per-class spec cache,
   uploads and seeds; `comfy run --set/--upload/--params`; PNG `prompt` chunks; then
   `comfy mcp portrait.json`. Done.
3. **Saved workflows, read-only, and the converter.** `ListWorkflows`, `GetWorkflow`,
   `EditorWorkflow.toApi` with its fixture pairs, then the `Saved` and `Gallery` sources,
   `ListTemplates` and `SearchTemplates`. Done.
4. **Saved workflow writes.** `SaveWorkflow`, `MoveWorkflow`, `DeleteWorkflow`. Done.
5. **`comfy codegen` and the builder,** on top of `NodeSpec` and the layer 1 check. Done, except
   shipping `effect-comfy/nodes`.

The builder comes last, not second, for two reasons. It depends on everything in step 1 (it is
the same spec decoder and the same run-time check, plus a code generator), so building it second
saves nothing. And templates and saved workflows serve every surface (CLI, MCP, console) with the
workflows people already make in the editor, while the builder serves only people writing new
graphs in TypeScript. If that is the main use, steps 3 to 5 can swap.

## Decisions

The design questions were settled on these lines: be ambitious, but never at the cost of
maintainability, readability or Effect's conventions.

1. **Naming.** Every input is settable by default and always validated against `/object_info`.
   Declared settings add names, aliases, defaults and descriptions on top.
2. **Seeds.** Kept as in the file by default, so runs are reproducible; `randomizeSeeds` and
   `--randomize-seeds` opt in to new ones.
3. **Converter scope.** Subgraphs are in the first version. Editor-only nodes go through the
   handler registry, with KJNodes' Get/Set as a built-in handler; unknown nodes fail by name.
4. **Node types.** Types for ComfyUI's core nodes are to ship as `effect-comfy/nodes`, generated
   by `comfy codegen` against a pinned ComfyUI version recorded in the file (not built yet). Users
   regenerate per server for custom nodes.
5. **Multi-user.** An optional `user` on the connection, sent as `comfy-user` with every request.
6. **Settings in ComfyUI's files.** Under one namespaced key, `extra["effect-comfy"]`, which
   ComfyUI keeps and ignores.
7. **Per-template MCP tools.** Yes, opt-in by naming the workflow files (`comfy mcp a.json`),
   derived from `DescribeTemplate`.

Still to check before the step that needs it:

- that the editor keeps `extra["effect-comfy"]` through a load and save (step 3);
- that shipping types generated from ComfyUI's node definitions is compatible with ComfyUI's
  GPL-3.0 licence (step 5, before `effect-comfy/nodes`). Files that `comfy codegen` writes carry
  each class's description and each input's tooltip as doc comments, read from the user's own
  server into the user's own project; a shipped `effect-comfy/nodes` would carry ComfyUI's text,
  which is part of this question. The repository's fixtures use made-up text.

## Prior art

- **Addressing by title:** comfy_api_simplified (sets every match), hordelib (titles as the
  namespace, every binding audited against the node's real inputs; the model for our check).
- **Slots and templates:** comfy-cli's `comfy workflow slots` / `set-slot` / `run-template` and
  Comfy-Org's comfy-mcp `list_workflow_slots`; artokun's comfyui-mcp `template_schema` and dry-run
  validation.
- **Typed builders:** @saintno/comfyui-sdk's `cfli codegen` (typed links and combos, no ranges,
  model lists in types), @stable-canvas/comfyui-client (a fixed snapshot), ComfyScript (stubs and
  enums generated from the live server, and a transpiler from both formats to code).
- **Converters:** comfy-cli's `workflow_to_api.py` (the most complete headless one; GPL), and the
  frontend's `graphToPrompt` and `ExecutableNodeDTO`, which are the reference behaviour.
- **MCP:** joenorton's comfyui-mcp-server (one tool per workflow file, but placeholders in the
  JSON), Comfy-Org's comfy-mcp (spend confirmation for paid API nodes).
