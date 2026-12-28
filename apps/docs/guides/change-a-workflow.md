---
title: Change an existing workflow
summary: Set values, put a node between two others, and see what is different, without drawing it again.
search: edit, modify, patch
section: Workflows in your code
next: images-and-files, follow-a-run
---

::Result{file="patch"}

You have a workflow as a file, and want it a little different: another text, more steps, a LoRA in between. `RunTemplate` is enough to set values, as [run a workflow you saved](/guides/run-a-saved-workflow) shows. This guide is for all the rest.

`poster.json` is in ComfyUI's API format. The editor writes it with **File** and **Export (API)**. What **Save** writes is another format, and `comfy convert saved.json --out poster.json` makes this one from it.

`nodes.ts` and `comfy.ts` are those of [Get started](/guides/get-started).

## Read it

::Program{file="read"}

A workflow in this format is an object with a node for each number. `ApiWorkflow.ApiWorkflow` is its schema, so a file that isn't a workflow fails here, and says where.

## Set values

::Program{file="patch"}

The number of a node says nothing about it, and a node that somebody deletes and makes again gets another one. So look nodes up by what they are. `findSingle` finds the one with a title or a class, and fails if there is none, or more than one.

`patch` gives you a new workflow with other values, and leaves `poster` as it was. A value of `undefined` takes an input away.

Both give a `Result`, since they can fail and do nothing else. `Effect.fromResult` makes it part of your program.

## Put a node in between

::Program{file="lora"}

`Graph.findSingle` finds a node by its class in `nodes.ts`, and so knows its outputs: `loader.MODEL` can only go where a model goes.

`Graph.build` adds nodes `onto` a workflow. `replaceUses` hands over: whatever read the model from the loader reads it from the LoRA now. What the workflow does with it further on, you don't have to know.

## See what is different

::Program{file="diff"}

`ApiWorkflow.diff` compares two workflows by what their nodes are, not by their numbers. So it also works for two files that someone exported on different days, and tells you what changed between them.

A link is the number of a node, and which of its outputs, counted from 0.

## Make it TypeScript

```sh beside
$$ cp $SITE/samples/files/poster.json .
$? npm install --global effect-comfy-cli
$ comfy to-ts poster.json
```

When you change more than you keep, take the workflow over into your code. `comfy to-ts` writes the calls that make the same nodes. It takes either format, and a picture that ComfyUI saved.

From there on it is a workflow like any that [you write yourself](/guides/write-a-workflow).

## What can go wrong

- **SingleNodeNotFound.** No node is like that, or several are. The error names them. Give the one you mean a title in the editor, or pass `findSingle` a function that picks it.
- **UnknownNodes.** You gave `patch` the number of a node that isn't there.
- **"This workflow is as ComfyUI's editor saves it."** The file is in the editor's own format, with `nodes` and `links` in it. Export it with **Export (API)**, or run `comfy convert`. In a program, `EditorWorkflow.toApi` does the same, with the node definitions that `GetObjectInfo` gives.
- **ComfyUI refuses the result.** `patch` sets what you give it, whether the node takes it or not. `ComfyPreflight.check` tells you before you queue, as in [write a workflow](/guides/write-a-workflow#mistakes-that-only-your-comfyui-knows).
