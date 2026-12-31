# effect-comfy

A [ComfyUI](https://github.com/comfyanonymous/ComfyUI) client built on [Effect](https://effect.website).

> Early days: the API may change.

## Packages

| Package            | Folder                                           | npm                                                                |
| ------------------ | ------------------------------------------------ | ------------------------------------------------------------------ |
| `effect-comfy`     | [packages/effect-comfy](./packages/effect-comfy) | [effect-comfy](https://www.npmjs.com/package/effect-comfy)         |
| `effect-comfy-cli` | [apps/cli](./apps/cli)                           | [effect-comfy-cli](https://www.npmjs.com/package/effect-comfy-cli) |

Usage is in the package's [README](./packages/effect-comfy/README.md), and runnable
[examples](./examples/README.md) cover the common tasks, from a first image to testing your own
code against a fake ComfyUI.

## The `comfy` command

`apps/cli` is published to npm as `effect-comfy-cli`, which installs the `comfy` command
(`npm install --global effect-comfy-cli`). From a checkout, `bun run comfy` runs it from source:

```sh
bun run comfy --help
bun run comfy get-queue
bun run comfy run workflow.json --out ./images   # a workflow saved or exported from ComfyUI
bun run comfy run saved:portraits/fox.json       # a workflow saved in ComfyUI
bun run comfy run gallery:default                # a template from ComfyUI's gallery
bun run comfy search-templates --query "remove background"  # the gallery's templates for a task, the best fit first
bun run comfy suggest-nodes --node-class KSampler  # what to link to a node's inputs and outputs, the likeliest first
bun run comfy list-workflows                     # the workflows saved in ComfyUI
bun run comfy move-workflow --from fox.json --to portraits/fox.json --yes  # --yes on commands that change data
bun run comfy run workflow.json --set Positive.text="a cat" --set 3.steps=30
bun run comfy run output.png --randomize-seeds   # rerun an image ComfyUI saved
bun run comfy run workflow.json --params         # what --set can change
bun run comfy run workflow.json --no-embed       # images without the workflow in them (the prompt stays)
bun run comfy upload-image ./cat.png             # upload a local image to ComfyUI's input folder
bun run comfy get-image ComfyUI_00001_.png --out ./cat-out.png  # download a stored file from ComfyUI
bun run comfy codegen --out src/nodes.ts         # the server's node classes, as functions to call
bun run comfy codegen --out src/few-nodes.ts --from-workflows workflow.json --classes KSampler  # just those
bun run comfy models --out src/models.d.ts       # the server's model names, for your editor to suggest; git ignores it
bun run comfy convert workflow.json --out workflow.api.json  # editor format to API format
bun run comfy queue-prompt --workflow "@workflow.api.json"  # a flag that takes JSON reads a file too, or stdin with @-
bun run comfy to-ts workflow.json --out src/workflow.ts  # a workflow as code that calls src/nodes.ts
bun run comfy draw workflow.json                 # a picture of a workflow to share: workflow.workflow.png
bun run comfy draw job:last --copy               # the last run with its images, on the clipboard
bun run comfy write-prompt "two shopkeepers shaking hands" --for workflow.json --model deepseek-flash  # a prompt in the form the workflow's model reads (or --clip + --clip-type in ComfyUI)
bun run comfy write-prompt "a poster for a jazz night" --model deepseek-flash  # the same, for the model of your ComfyUI that suits the request best
bun run comfy get-object-info > object_info.json # save the server's node list...
bun run comfy codegen --out src/nodes.ts --check --object-info object_info.json  # ...and use it offline
bun run comfy mcp                                # MCP tools over stdio
bun run comfy mcp --readonly                     # read-only MCP tools only (no workflows or mutations)
bun run comfy mcp portrait.json                  # plus a portrait tool taking its inputs
COMFY_HOST_TOKEN=... bun run comfy serve         # RPC host on ws://127.0.0.1:8189/rpc
COMFY_HOST_TOKEN=... bun run comfy serve --backend gpu-0=http://127.0.0.1:8188 --backend gpu-1=http://192.168.1.20:8188  # several as one
bun run comfy backends list-backends             # how each of those is, asked of the host at COMFY_HOST_URL
```

`COMFYUI_URL` (default `http://127.0.0.1:8188`) picks the ComfyUI server; behind a proxy that asks for a
login, write it as `https://user:password@comfy.example.com`. `COMFYUI_USER` is the
user whose saved workflows to read on a server started with `--multi-user`. With `COMFY_HOST_URL` and
`COMFY_HOST_TOKEN` set, every command except `serve` goes through a `comfy serve` host instead, which can have
[several ComfyUIs behind it](apps/cli/README.md#several-comfyuis-as-one).
`--backend`, `--tags`, `--affinity` and `COMFY_BACKEND` pick one of the ComfyUIs behind such a host, so a
command that has one of them without `COMFY_HOST_URL` stops. With `COMFY_HOST_ADMIN_TOKEN` set as well,
`comfy serve` gives ComfyUI's log, which holds everyone's prompts, only to that token, and takes only from it
the `comfy backends` commands that change something.
`serve` needs `COMFY_HOST_TOKEN` too (for example `export COMFY_HOST_TOKEN=$(openssl rand -base64 32)`),
and never prints it. It listens on 127.0.0.1 and bounds each WebSocket message to 32 MiB by default
(`--max-payload` or `COMFY_HOST_MAX_PAYLOAD`, in bytes, at least 1); with `--listen 0.0.0.0` other
machines can connect, and since the WebSocket is not encrypted, it warns that the token crosses the
network in the clear. For a browser page, which cannot send the token as a header,
`--session-path /session` adds a route where the page posts the token once for an `HttpOnly`
session cookie, and `--cookie-auth` lets that cookie open `/rpc`. A page on the host's own origin may call it; one on
another origin of the same site needs `--allowed-origin https://app.example.com` (repeatable). A
`--config` file takes `sessionPath`, `cookieAuth` and `allowedOrigins`, which the flags override.

`codegen`, `models`, `convert`, `to-ts` and `draw` need only the server's node list. Given `--object-info` and a list
saved with `comfy get-object-info > object_info.json`, they call no server, so they run in CI or a build step with no
ComfyUI. That list also names every model on the server and every image in its input folder, so don't commit one from
a server you use to a public repo. A node list read from a file does not say which ComfyUI it came from, so `codegen`
records no version then.

`effect-comfy-cli` also holds the program through which TypeScript 7.1 asks a running ComfyUI for its
saved workflows, their inputs and its models. That is for writing a program with `effect-comfy`, not for the
terminal: see [Types from your ComfyUI](./packages/effect-comfy/README.md#types-from-your-comfyui).

### ComfyUI on demand

With `COMFY_LOCAL` naming a file that says where ComfyUI is on your computer, a folder or a Docker image, the
commands start it when they need it. It gives the GPU's memory back 5 minutes after the last prompt or call and
stops after 30 minutes without use, and commands and programs that run at once share it. `COMFYUI_URL` and
`COMFY_HOST_URL` come first, so unset them.

```sh
echo '{"folder": {"path": "/home/me/ComfyUI"}}' > ~/comfy.json
export COMFY_LOCAL=~/comfy.json
bun run comfy run workflow.json                  # starts ComfyUI if it does not run
bun run comfy down                               # stops it now; `up` starts it ahead
```

[docs/on-demand.md](./docs/on-demand.md) has the settings, for Docker too, and how it works.

### Run records

`comfy run` keeps a small record of each run on your computer, one JSON file each in
`~/.local/state/effect-comfy/runs`: the settings and models it ran with and on which ComfyUI, how long it
waited, how long each node took, what came from the cache, and how it ended. A run that hangs or is killed
leaves one too, up to where it got. Prompts are hidden, and so is every other text that may not be a
setting. The newest 500 are kept.

`comfy run --no-record` leaves none, and `COMFY_RECORD=false` turns them off for good. `COMFY_RECORD_DIR`
names another folder. `comfy trace` reads them, without asking ComfyUI anything:

```sh
bun run comfy trace list                         # the runs, the newest first
bun run comfy trace show                         # the last run: what ran where, each node's time, why it failed
bun run comfy trace show 5f0c1a                  # another one, by its id in the list
bun run comfy run workflow.json --profile        # looks at what the GPU does in a step, for comfy trace show
bun run comfy trace diff                         # the last two: what changed, where the time went, what ran again
bun run comfy trace now                          # what each run in progress is doing
bun run comfy trace export --out run.json        # a timeline to open at https://ui.perfetto.dev
```

All but `export`, which writes JSON anyway, take `--json`. [docs/run-records.md](./docs/run-records.md) says
what a record shows and what it hides.

### Drawing a workflow

`comfy draw` makes a picture of a workflow to share, with the nodes as ComfyUI's editor shows them,
without a browser. It lays the workflow out anew so that it can be read in a picture. The picture holds
the workflow as you saved it, so ComfyUI opens that when it is dropped on the editor.

![A text-to-image workflow in the Nodes 2.0 look, in a window, with the image it made on its Save Image node and blurred behind the window](./docs/images/draw.png)

```sh
comfy draw workflow.json                            # writes workflow.workflow.png in this folder
comfy draw ComfyUI_00001_.png --out fox.svg         # an image ComfyUI saved, shown on the node that saved it
comfy draw saved:portraits/fox.json --look classic  # a workflow saved in ComfyUI, on the classic canvas
comfy draw job:last --size og --copy                # the last run with its images, sized for a link preview
comfy draw large.json --size og --look nodes2       # whole nodes, also where their text gets very small
comfy draw workflow.json --only Sampling --ids      # one group, with the nodes' ids
comfy draw workflow.json --highlight KSampler       # all else faded
comfy draw workflow.json --subgraph Upscale         # what is in a subgraph
comfy draw workflow.json --layout saved             # with the nodes where you put them
comfy draw workflow.json --theme nord.json --caption "28 steps" --no-embed
comfy draw ComfyUI_00001_.png --card --size og      # the image, large, with what made it: ComfyUI_00001_.card.png
```

- **What to draw:** a file in either format, a PNG ComfyUI saved, `-` for stdin, `saved:<path>`, or
  `job:<id>` for one ComfyUI ran, with the images it made and a mark on the node it failed at.
  `--picture 7=cat.png` puts a picture on a node. `--only`, `--highlight` and `--subgraph` take ids or
  titles.
- **Where the nodes go:** `--layout tidy` is the easiest to read in the size you ask for, `steps` has a
  column for each step, `rows` goes on in rows below, `cards` puts the nodes close together with labels
  in place of the links, and `saved` leaves them where they are in the editor. All but `saved` leave out
  the workflow's notes, unless you pass `--notes`.
- **How it looks:** `--look nodes2` or `classic` as in the editor, or `overview`, which draws each node as
  a tile with its title and the one value that tells most of it, such as its model or the first words of
  a prompt. Without the flag it is `nodes2`, or `overview` when a `--size` would leave the text of the nodes
  smaller than 7 pixels. The command says when it does that, and `--look nodes2` draws the nodes whole anyway.
  `--theme dark`, `light` or a file exported from Settings > Appearance; `--size og`, `square`,
  `landscape`, `vertical`, `slide` or `1200x630`, at `--scale` 2; `--title` and `--caption` for the window
  around it, or `--bare` for the canvas alone and `--transparent` for the nodes alone.
- **What the window stands on:** `--backdrop picture` is the image that the workflow made, blurred, so
  each drawing has the colors of its own result. Then there are `aurora` (soft lights), `gradient`,
  `dots`, `blueprint` and `none`, or your own colors: `"#b39ddb,#64b5f6"` for a gradient and
  `"aurora:#b39ddb,#64b5f6"` for lights. `--padding` says how much of it is around the window. Without
  the flag it is `picture`, or `gradient` for a drawing that shows no image.
- **Where it goes:** `--out` ending in `.png` or `.svg`, or `--copy` for the clipboard, on a Mac or, with
  `wl-copy` or `xclip`, on Linux.

**A card for a result:** `--card` shows the image itself, large, with the prompt, the model, the LoRAs, the
settings and the seed that made it, and where there is room a small sketch of the workflow without its words.
It takes these from what ComfyUI ran, which a PNG it saved and a `job:<id>` have. Of the workflow's many texts
and numbers it shows those that lead to the image, and none that it is not certain of. With another workflow,
give the image with `--picture cat.png`, up to four times. Then it shows what the workflow says now, without
the seed, or what each PNG says that ComfyUI saved, as far as they agree. `--hide prompt`, `models`, `loras`,
`settings`, `seed` or `workflow` (the sketch) leaves that out, and `--title` puts a
line of yours above it all. The file of a card does not have the workflow in it, unless you pass `--embed`.

**Any other picture gives the workflow away**, prompts, notes and file names included, unless you pass
`--no-embed`, and then what its nodes show can still be read. With `--only` or `--subgraph` the file has just that part. What
other programs wrote in the pictures it shows, such as the workflow in a PNG that ComfyUI saved, is left out. The names of a node's values come from
ComfyUI or `--object-info`, and without either the picture shows the values alone. Chinese, Japanese and
Korean text takes a typeface of your system, or `--font`. Other scripts, such as Arabic or Hindi, need `--font` in a PNG: without it they are
left blank, and `comfy draw` says so.

`COMFY_DRAW_LAYOUT`, `COMFY_DRAW_LOOK`, `COMFY_DRAW_THEME`, `COMFY_DRAW_SIZE`, `COMFY_DRAW_CAPTION`,
`COMFY_DRAW_BACKDROP`, `COMFY_DRAW_PADDING` and `COMFY_DRAW_FONT` set those flags when you leave them out. The library's
[README](./packages/effect-comfy/README.md#drawing-a-workflow) says what is not in the picture and how
to draw from your own code.

## Development

Requires [Bun](https://bun.sh) 1.4.5 or newer and Node 22.19 or newer.

```sh
bun install     # also patches TypeScript and oxlint with the Effect language service
bun run check   # typecheck, lint, test, build, across every package, then check the packed packages
```

Effect's source, at the version this package pins, is vendored in `repos/effect` (a squashed
`git subtree`) so you and coding agents can read it. After bumping `effect`, run
`bun run sources:update`.

The rules for changing the code are in [AGENTS.md](./AGENTS.md). The tooling and the release process are in
[CONTRIBUTING.md](./CONTRIBUTING.md).

## License

MIT
