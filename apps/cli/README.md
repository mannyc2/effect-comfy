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
comfy trace show                         # how the last run went: each node's time, or why it failed
comfy mcp                                # MCP tools over stdio
```

`comfy run` keeps a record of each run on your computer, with its settings, model names and timings but
not its prompts. `comfy trace` lists them, sums one up, compares two, shows what a run in progress does, and
exports one as a timeline for [Perfetto](https://ui.perfetto.dev). `--no-record` leaves none, and `COMFY_RECORD=false` turns them off for good
([what is in one](https://github.com/mannyc2/effect-comfy/blob/main/docs/run-records.md)).

`COMFYUI_URL` (default `http://127.0.0.1:8188`) picks the ComfyUI server; one behind a login is
`https://user:password@comfy.example.com`. Or let the commands start the one on
your computer when they need it: put `{"folder": {"path": "/home/me/ComfyUI"}}` or
`{"docker": {"image": "my-comfyui", "options": ["--gpus", "all"]}}` in a file, name it in `COMFY_LOCAL`, and leave
`COMFYUI_URL` unset, which comes first. It gives the GPU's memory back when it is idle, and stops after half an hour without use
([its settings](https://github.com/mannyc2/effect-comfy/blob/main/docs/on-demand.md)). Every command and
setting is described in the
[repository's README](https://github.com/mannyc2/effect-comfy#the-comfy-command).

## Types for a program

When you write a program with [effect-comfy](https://www.npmjs.com/package/effect-comfy), this package also lets
TypeScript 7.1 ask your running ComfyUI for its saved workflows, their inputs and its models, for your
editor to suggest and check. Install it with `npm install --save-dev effect-comfy-cli`, and see
[Types from your ComfyUI](https://github.com/mannyc2/effect-comfy/blob/main/packages/effect-comfy/README.md#types-from-your-comfyui).
