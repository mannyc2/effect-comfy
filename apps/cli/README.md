# effect-comfy-cli

The `comfy` command: [ComfyUI](https://github.com/comfyanonymous/ComfyUI) from the terminal, as an
MCP server, or behind an RPC host. Built on [effect-comfy](https://www.npmjs.com/package/effect-comfy).

> Early days: the commands and their flags may change.

```sh
npm install --global effect-comfy-cli
comfy --help
comfy run workflow.json --out ./images   # a workflow saved or exported from ComfyUI
comfy search-templates --query "remove background"  # find one in ComfyUI's template gallery, for comfy run gallery:<name>
comfy draw workflow.json                 # a picture of a workflow to share, laid out to be read
comfy draw ComfyUI_00001_.png --card     # the image, large, with the prompt, model and settings that made it
comfy write-prompt "two shopkeepers shaking hands" --for workflow.json --model deepseek-flash  # a prompt in the form the workflow's model reads
comfy write-prompt "a poster for a jazz night" --model deepseek-flash  # the same, for the model of your ComfyUI that suits the request best
comfy trace show                         # how the last run went: each node's time, or why it failed
comfy run workflow.json --profile        # looks at what the GPU does in a step, for comfy trace show
comfy mcp                                # MCP tools over stdio
```

`comfy run` keeps a record of each run on your computer, with its settings, model names and timings but
not its prompts. `comfy trace` lists them, sums one up, compares two, shows what a run in progress does, and
exports one as a timeline for [Perfetto](https://ui.perfetto.dev). `--no-record` leaves none, and `COMFY_RECORD=false` turns them off for good
([what is in one](https://github.com/mannyc2/effect-comfy/blob/main/docs/run-records.md)).
With this repository's [add-on](https://github.com/mannyc2/effect-comfy/blob/main/comfyui/effect-comfy-bridge/README.md)
in ComfyUI, `comfy trace show` also says where the time went: "38 of 51 seconds went on loading a model that ComfyUI had
just dropped from memory." `comfy trace list` says how much of all your runs went on that. After `comfy run --profile` it
says what the GPU did in one step of the sampler and what limits it, on an NVIDIA GPU
([an example](https://github.com/mannyc2/effect-comfy/blob/main/docs/run-records.md#a-close-look-at-one-step)).

`COMFYUI_URL` (default `http://127.0.0.1:8188`) picks the ComfyUI server; one behind a login is
`https://user:password@comfy.example.com`. Or let the commands start the one on
your computer when they need it: put `{"folder": {"path": "/home/me/ComfyUI"}}` or
`{"docker": {"image": "my-comfyui", "options": ["--gpus", "all"]}}` in a file, name it in `COMFY_LOCAL`, and leave
`COMFYUI_URL` unset, which comes first. It gives the GPU's memory back when it is idle, and stops after half an hour without use
([its settings](https://github.com/mannyc2/effect-comfy/blob/main/docs/on-demand.md)). Every command and
setting is described in the
[repository's README](https://github.com/mannyc2/effect-comfy#the-comfy-command).

## Several ComfyUIs as one

`comfy serve` takes the ComfyUI of each of your graphics cards or machines, under a name you choose, and serves them as one:

```sh
export COMFY_HOST_TOKEN=$(openssl rand -base64 32)
comfy serve --backend gpu-0=http://127.0.0.1:8188 --backend gpu-1=http://192.168.1.20:8188
```

With the same token, and the address it prints in `COMFY_HOST_URL`, the other commands call it instead of a ComfyUI:

```sh
export COMFY_HOST_URL=ws://127.0.0.1:8189/rpc
comfy run workflow.json                   # on the one with the least to do
comfy run workflow.json --backend gpu-1   # on the one you name
comfy backends list-backends              # how each of them is, and how much it has to do
comfy backends drain-backend --backend-id gpu-1 --yes   # gives it no new work; undrain-backend takes it back
```

It listens on this computer only. For other machines add `--listen 0.0.0.0`, and give them `ws://<this computer's address>:8189/rpc`.
The token then crosses the network unencrypted, so do that on a network you trust, or behind a proxy with TLS and `wss://`.

- `COMFY_BACKENDS=gpu-0=http://...,gpu-1=http://...` is another way to name them. So is a TOML, YAML or JSON file for `--config`,
  which also gives each a `weight` and `tags`: `comfy run workflow.json --tags sdxl` runs on one that has the tag.
- `--routing consistent-hash` prefers the same card for the workflows with one model, so that it stays loaded. When that card has clearly
  more to do than the others, the next one goes elsewhere. `--backend` pins a run.
- Each ComfyUI has its own saved workflows. `--userdata-backend gpu-0` says whose the host uses. Without it, `list-workflows` and
  `run saved:...` need `--backend`, as `clear-queue`, `clear-history`, `free-memory`, `interrupt --any` and
  `subscribe-logs` always do.
- Set `COMFY_HOST_ADMIN_TOKEN` for `comfy serve` when others use it: without it, `COMFY_HOST_TOKEN` opens everything. With it, only the
  admin token opens `drain-backend`, `undrain-backend`, `reset-circuit` and ComfyUI's log (`comfy subscribe-logs --backend gpu-0`). Set
  both for yourself, and give others only `COMFY_HOST_TOKEN`. That keeps them from the controls, not from each other: whoever has it
  can read everyone's prompts and images, clear a queue, stop another's run and delete saved workflows.
- `GET /healthz` says whether the host runs and `/readyz` whether a ComfyUI is ready. `--metrics` adds `/metrics` for Prometheus. All
  three answer without a token.

```toml
# comfy serve --config pool.toml
routing = "consistent-hash"
userdataBackend = "gpu-0"

[backends.gpu-0]
url = "http://127.0.0.1:8188"
tags = ["sdxl"] # lowercase

[backends.gpu-1]
url = "http://192.168.1.20:8188"
weight = 2 # for a card that can do twice the work
```

Flags win over the file. The tokens are never in it.

`comfy serve --help` has the rest. To do the same in a program, see
[example 11](https://github.com/mannyc2/effect-comfy/blob/main/examples/src/11-multi-backend-host.ts).

## Types for a program

When you write a program with [effect-comfy](https://www.npmjs.com/package/effect-comfy), this package also lets
TypeScript 7.1 ask your running ComfyUI for its saved workflows, their inputs and its models, for your
editor to suggest and check. Install it with `npm install --save-dev effect-comfy-cli`, and see
[Types from your ComfyUI](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/README.md#types-from-your-comfyui).
