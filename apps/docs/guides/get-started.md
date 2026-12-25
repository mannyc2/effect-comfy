---
title: Get started
summary: From an empty folder to a picture on your disk, in one short program.
section: Start here
next: run-a-saved-workflow, write-a-workflow, follow-a-run
---

::Result{file="save"}

You need a ComfyUI that runs somewhere, and [Node](https://nodejs.org) 22.19 or newer. The programs on this page run in your browser too. There they call the fake ComfyUI that the library has for tests, so the pictures come from a shelf and not from a model.

## Install it

```sh beside
$? npm install effect-comfy effect @effect/platform-node
```

`effect` is a peer dependency, so your project decides on its version: 4.2.0 or a later one of 4. `@effect/platform-node` has Node's network and files for it.

## Reach your ComfyUI

::Program{file="reach"}

`ComfyClient` is one function for all that ComfyUI can be asked. You give it the name of a call, and what the call takes. `GetSystemStats` takes nothing and tells you what it runs on.

If Effect is new to you: an Effect is a piece of work that hasn't started. `yield*` runs one and gives you its result, as `await` does for a promise. So `program` reads from top to bottom, and nothing happens before `runMain`.

`Comfy` says where your ComfyUI is and what to call it with. If yours is on another machine or port, change `baseUrl`.

## See which models it has

::Program{file="models"}

`ListModels` takes the name of a folder under ComfyUI's `models`. You need one of these names in a moment.

The compiler knows every call: its name, what it takes, and what comes back. What ComfyUI answers is checked against the same types when it arrives.

## Get its nodes as functions

```sh beside
$? npm install --global effect-comfy-cli
$ comfy codegen --out nodes.ts
$< nodes.ts /const EmptyLatentImage =/,/^})/ /const VAEDecode =/,/^})/
```

`comfy codegen` asks your ComfyUI for its node classes and writes a function for each, those of custom nodes too. An input that can't be left out, a number that has a range, a link that takes a `MODEL`: the file says it all, so your editor helps you and the compiler finds your mistakes.

Run it again when you install a custom node or update ComfyUI.

## Write a workflow and run it

::Program{file="run"}

Each call is a node, and what it gives you is its outputs. You wire nodes by passing outputs on: `clip` goes into both prompts. A link of the wrong type doesn't compile.

`Graph.compile` takes the nodes that save something, and gives you the workflow as ComfyUI's API wants it.

`Run` queues it and tells you all that happens, as a stream of events. `ComfySchema.outputsOf` waits for the end and gives you only what came out.

## Save the picture

::Program{file="save"}

ComfyUI keeps the picture in its `output` folder. `GetImage` gets you its bytes, and `writeFile` puts them where your program runs.

Files come from `NodeServices.layer`, as the network does from the layers in `Comfy`. A program asks for what it needs, and the last lines say where that comes from. In a test you give it something else, and the program stays as it is.

## What can go wrong

- **ComfyUI could not be reached.** Nothing answers at `baseUrl`. Open the address in a browser: you should see the editor. ComfyUI listens only to its own machine unless you start it with `--listen`.
- **Value not in list.** The workflow names a model that your ComfyUI doesn't have. Take one that `ListModels` gives you.
- **Node not found.** The workflow was written for a ComfyUI with other custom nodes. Install them there, and run `comfy codegen` again.

[When a run fails](/guides/when-a-run-fails) shows how your program can tell these apart and what it can do.
