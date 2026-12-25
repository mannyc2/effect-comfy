---
title: Write a workflow in TypeScript
summary: Nodes are functions and links are values, so the compiler reads your workflow before ComfyUI does.
search: graph, builder, type safe
section: Workflows in your code
next: change-a-workflow, follow-a-run
---

::Result{file="run"}

In the editor a workflow is a drawing. In code it is a function: you can call it with other words, put it in a loop, leave a part out, and see in a pull request what somebody changed.

The nodes come from `nodes.ts`, which `comfy codegen` writes from your own ComfyUI, and `comfy.ts` says where that is. [Get started](/guides/get-started) makes both.

## A workflow is a function

::Program{file="compile"}

Calling a node gives you its outputs. `CheckpointLoaderSimple` has three, so you take it apart: `model`, `clip` and `vae`. A node with one output is that output: `latent` goes straight into `VAEDecode`.

Give `Graph.compile` the nodes whose results you want to keep. It finds all that they need, and writes what ComfyUI's API takes: numbered nodes, with a link as the number of a node and which of its outputs. A `SaveImage` that you don't give it is left out, without an error.

You name only what matters to you. Everything else, such as the sampler and its 20 steps, gets the value that the node starts with in the editor.

## Run it

::Program{file="run"}

`Run` queues the workflow and follows it. The second picture comes sooner than the first: ComfyUI keeps what it made, and runs only the nodes that something changed for. The new text changes nothing about the model, so that isn't loaded again.

## Leave parts out

::Program{file="parts"}

`Graph.compile` skips what is `undefined`, with all the nodes that only it needs. So a part that you don't always want is an `if`, or a `?` as here: without `scale` there is no second picture, and nothing is made larger for it.

The names you give the results are yours. `ids` tells you which node each one is, for when you want the files of one of them: `outputs[ids.print]`.

## Open it in the editor

::Program{file="open"}

Someone will want to turn the knobs by hand. `EditorWorkflow.fromApi` puts the nodes in columns and draws the links, and `SaveWorkflow` puts the file where ComfyUI's sidebar shows it.

What they save there you can run as it is: [run a workflow you saved](/guides/run-a-saved-workflow). To have it as TypeScript again, use `comfy to-ts`, which [change an existing workflow](/guides/change-a-workflow) shows.

## Mistakes that the compiler finds

```ts wrong beside
import * as Nodes from "./nodes.ts"

const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
  ckpt_name: "sd_xl_base_1.0.safetensors"
})
// ---cut---
const images = Nodes.VAEDecode({ samples: model, vae })
```

```ts wrong beside
import * as Nodes from "./nodes.ts"

const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
  ckpt_name: "sd_xl_base_1.0.safetensors"
})
// ---cut---
const positive = Nodes.CLIPTextEncode({ text: "a cabin in the snow" })
```

```ts wrong beside
import * as Nodes from "./nodes.ts"

const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
  ckpt_name: "sd_xl_base_1.0.safetensors"
})
const text = "a cabin in the snow"
// ---cut---
const latent = Nodes.KSampler({
  model,
  positive: Nodes.CLIPTextEncode({ text, clip }),
  negative: Nodes.CLIPTextEncode({ text: "blurry", clip }),
  latent_image: Nodes.EmptyLatentImage(),
  sampler_name: "eulr"
})
```

A link has the type of what goes through it, so a model can't go where the picture's data belongs. An input that has no value to start with has to be there. And of the choices that a node has, only those that exist will do. Your editor shows such mistakes, and `npx tsc` finds them in all of your files, once you have [a `tsconfig.json`](/guides/get-started#check-the-types).

`comfy codegen --check --out nodes.ts` fails when ComfyUI's nodes are no longer those in `nodes.ts`. Run it where your tests run, and you hear of an update that added, changed or removed one. If there is no ComfyUI to ask, `--object-info` takes a file that `comfy get-object-info` wrote.

## Mistakes that only your ComfyUI knows

::Program{file="check"}

Which models there are, the compiler can't know. `ComfyPreflight.check` asks your ComfyUI, and looks at each value: whether the file is there, whether a number is in its range, whether a choice still exists. Nothing is queued for it.

Here the model has a wrong name, and `denoise` is too high. In a program of yours, `ComfyPreflight.checkOrFail` does the same and fails with the problems, before you queue something expensive.

## Have your models suggested

```sh beside
$ comfy models --out models.d.ts
$< models.d.ts /interface/,/LoraLoader/
```

With this file in your project, your editor suggests the names of the files that your ComfyUI has. Any other name still compiles, since a colleague may have other models. The names can be private, so `comfy models` tells git to ignore the file.

## What can go wrong

- **PromptValidationError.** ComfyUI refused the workflow. The error says which input of which node, and `ComfyPreflight` says it before you queue.
- **The same picture each time.** The seed is 0 unless you give one. Draw one with `const seed = yield* Random.nextIntBetween(0, 2 ** 32)`, and pass it to the sampler.
- **A node is missing from `nodes.ts`.** The custom node isn't installed on the ComfyUI that you asked. Install it, start ComfyUI again, and run `comfy codegen`.
- **A node takes something the types don't know.** Some custom nodes describe their inputs in ways of their own. `Graph.unchecked` makes a node of any class, and checks nothing about it.
