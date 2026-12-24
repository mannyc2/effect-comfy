# effect-comfy-cli

The `comfy` command: [ComfyUI](https://github.com/comfyanonymous/ComfyUI) from the terminal, as an
MCP server, or behind an RPC host. Built on [effect-comfy](https://www.npmjs.com/package/effect-comfy).

> Early days: the commands and their flags may change.

```sh
npm install --global effect-comfy-cli
comfy --help
comfy run workflow.json --out ./images   # a workflow saved or exported from ComfyUI
comfy draw workflow.json                 # a picture of a workflow to share, as the editor shows it
comfy mcp                                # MCP tools over stdio
```

`COMFYUI_URL` (default `http://127.0.0.1:8188`) picks the ComfyUI server. Every command and
setting is described in the
[repository's README](https://github.com/mannyc2/effect-comfy#the-comfy-command).
