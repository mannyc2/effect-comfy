---
title: Get started
summary: From an empty folder to a picture on your disk, in one short program.
search: install, setup, tutorial, quick start
section: Start here
next: run-a-saved-workflow, write-a-workflow, follow-a-run
---

::Result{file="save"}

You need a ComfyUI that runs somewhere, and [Node](https://nodejs.org) 22.19 or newer. The programs on this page run in your browser too. There a fake ComfyUI answers, which the library has for tests, so the pictures are ready-made and no model paints them.

{{standing}}

## Install it

```sh beside
$? npm install effect-comfy effect @effect/platform-node
$? npm pkg set type=module
```

effect-comfy is built on [Effect](https://effect.website), a TypeScript library for work that can fail, take long or be stopped halfway. `effect` is a peer dependency, so your project decides on its version: 4.2.0 or a later one of 4. `@effect/platform-node` has Node's network and files for it.

`npm pkg set type=module` says that your files use `import`. `npm init` writes the opposite, `commonjs`, and then Node refuses them.

## Reach your ComfyUI

::Program{file="reach"}

`ComfyClient` is one function for all that ComfyUI can be asked. You give it the name of a call, and what the call takes. `GetSystemStats` takes nothing and tells you what it runs on.

If Effect is new to you: an Effect is a piece of work that hasn't started. `yield*` runs one and gives you its result, as `await` does for a promise. So `program` reads from top to bottom, and nothing happens before `runMain`.

`Comfy` says where your ComfyUI is and what to call it with. If yours is on another port or machine, such as one that you rent at RunPod, change `baseUrl` to its address. If it asks for authentication, such as a password, a token or an API key, give `layer` the `headers` for that too.

Put the program in `picture.ts`, and run it with `node picture.ts`.

## See which models it has

::Program{file="models"}

`ListModels` takes the name of a folder under ComfyUI's `models`. You need one of these names in a moment. If there are none, put a checkpoint in `models/checkpoints` first.

The compiler knows every call: its name, what it takes, and what comes back. What ComfyUI answers is checked against the same types when it arrives.

## Get its nodes as functions

```sh beside
$? npm install --global effect-comfy-cli
$ comfy codegen --out nodes.ts
$< nodes.ts /const EmptyLatentImage =/,/^})/ /const VAEDecode =/,/^})/
```

`comfy codegen` asks your ComfyUI for its node classes and writes a function for each, those of custom nodes too. An input that can't be left out, a name that has to be in a list, a link that takes a `MODEL`: the file says it all, so your editor helps you and the compiler finds your mistakes.

The command asks the ComfyUI at `127.0.0.1:8188`. If yours is elsewhere, set `COMFYUI_URL` to its address, such as `http://studio:8188`. Run it again when you install a custom node or update ComfyUI.

## Write a workflow and run it

::Program{file="run"}

Put the name of one of your models at `ckpt_name`.

Each call is a node, and what it gives you is its outputs. You wire nodes by passing outputs on: `clip` goes into both prompts. The compiler refuses a link of the wrong type.

`Graph.compile` takes the nodes that save something, and gives you the workflow as ComfyUI's API wants it.

`Run` queues it and tells you all that happens, as a stream of events. `ComfySchema.outputsOf` waits for the end and gives you only what came out.

## Save the picture

::Program{file="save"}

ComfyUI keeps the picture in its `output` folder. `GetImage` gets you its bytes, and `writeFile` puts them where your program runs.

Files come from `NodeServices.layer`, as the network does from the layers in `Comfy`. A program asks for what it needs, and the last lines say where that comes from. In a test you give it something else, and the program stays as it is.

## Check the types

```sh beside
$? npm install --save-dev typescript
$? npx tsc
```

Node runs a file without a look at its types. Your editor shows what is wrong with them as you type, and `tsc` checks all of your files. Both read `tsconfig.json`:

```json
{
  "compilerOptions": {
    "module": "nodenext",
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true
  }
}
```

If all is well, `tsc` prints nothing.

## Keep the address in one place

::Program{file="shared"}

Every program needs `Comfy`. Move it to a file of its own, `comfy.ts`, and import it from there. The other guides do so too, and their `comfy.ts` is this one.

## What can go wrong

- **ComfyUI could not be reached.** Nothing answers at `baseUrl`. Open the address in a browser: you should see the editor. ComfyUI's desktop app uses port 8000. ComfyUI listens only to its own machine unless you start it with `--listen`.
- **Value not in list.** The workflow names a model that your ComfyUI doesn't have. Take one that `ListModels` gives you.
- **Node not found.** The workflow was written for a ComfyUI with other custom nodes. Install them there, and run `comfy codegen` again.

[When a run fails](/guides/when-a-run-fails) shows how your program can tell these apart and what it can do.
