---
title: Run a workflow you saved
summary: Take a workflow out of ComfyUI's editor and run it from code, with your own words in it.
search: template, parameters
section: Workflows in your code
next: change-a-workflow, images-and-files, give-an-agent-a-workflow
---

::Result{file="save"}

Many workflows already exist: you made them in ComfyUI's editor, or someone sent you one. You don't have to write them again. Your program names the workflow, says what is different this time, and gets the pictures.

`Comfy` comes from `comfy.ts`, which says where your ComfyUI is. [Get started](/guides/get-started#keep-the-address-in-one-place) makes that file.

## Find it

::Program{file="list"}

What you save in the editor lies on the server, and `ListWorkflows` names it. If it is in a folder, the folder is part of the name. From here on, put one of your names in place of `postcards/autumn.json`.

## See what it takes

::Program{file="describe"}

`DescribeTemplate` lists every input that has a value, with the value it was saved with. An input goes by the title of its node and its own name: `Positive.text` is the text of the node titled "Positive".

So give nodes a title in the editor, by a double click on the one they have. When two nodes with the same title both have the input, only their numbers tell them apart, as in `2.text`.

## Run it with your own words

::Program{file="run"}

`RunTemplate` runs the workflow as you saved it, except for what `params` says. The workflow on the server stays as it is, and what someone changes there in the editor is in your next run.

Each value is checked before ComfyUI gets any of it. A name that no input has, a model that isn't there, a number out of range: the run fails at once and says what to write.

A workflow that someone sent you often names a model you don't have. The error says where, such as node 4's `ckpt_name`. Put the name of one you have in `params`, as `"4.ckpt_name"`, and it runs.

## Make another picture each time

::Program{file="save"}

A saved workflow has a fixed seed, so the same words give the same picture. With `randomizeSeeds` each run gets a new one. A seed that you name in `params` stays yours.

`postcard` is a function now, so a program can call it for each text it has.

## Start from a picture

::Program{file="png"}

ComfyUI writes the workflow into each PNG that it saves. `boat.png` is one. `PngMetadata.workflow` reads it, and `Inline` runs a workflow that you have, in place of one on the server. That is all it takes to make a picture you like again with other words. If the text of yours isn't called `Positive.text`, `DescribeTemplate` says what it is called.

A JSON file works the same, in both formats that the editor writes: Save, and Export (API). Pictures that went through a chat or a website have often lost their workflow, and then `PngMetadata.workflow` fails with `InvalidPng`.

## From a terminal

```sh beside
$? npm install --global effect-comfy-cli
$ comfy run saved:postcards/autumn.json --set Positive.text="a fox in the snow" --out . | tail -n 1
$ comfy run saved:postcards/autumn.json --set Positive.txt="a fox in the snow" || true
```

`comfy run` does the same without a program. In place of `saved:` and a path it takes a JSON file or a PNG. It prints what happens as lines of JSON, so another program can read them, and `--out` says where to put the pictures. It also keeps a record of the run on your computer, unless you pass `--no-record`.

`--params` lists what can be set, as `DescribeTemplate` does.

## What can go wrong

- **TemplateInvalid.** A name or a value in `params` doesn't fit, or this ComfyUI lacks a model, or a node of a PNG or an Export (API) file. The error lists everything that is wrong at once, and what you may have meant.
- **WorkflowNotFound.** There is no such workflow. Look at what `ListWorkflows` gives, and write the folder and `.json` too. On a ComfyUI with several users, `user` in `comfy.ts` says whose workflows you mean.
- **ConversionFailed.** What the editor saved is translated before it runs, and one of the nodes can't be: it isn't installed there, or it has changed since. The error says which node it is. Install or update it, then open the workflow and save it again.
- **PromptValidationError.** ComfyUI refused it for something that only ComfyUI can check, such as a rule of a custom node's own. Or the file you gave isn't a workflow, and the message says what to do.
