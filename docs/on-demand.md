# ComfyUI on demand: `effect-comfy/local` and `COMFY_LOCAL`

A ComfyUI that nobody uses still holds models in the GPU's memory. This starts ComfyUI when a program or a
command needs it, shares it between them, has it give its memory back when it is idle, and stops it after a
longer while. It starts one that is on your computer already, in a folder or as a Docker image. It installs
neither ComfyUI nor Python, and downloads no image.

## From the terminal

Write a file that says where your ComfyUI is, as JSON, YAML or TOML, and name it in `COMFY_LOCAL`:

```json
{
  "folder": { "path": "/home/me/ComfyUI", "args": ["--lowvram"] },
  "unloadAfter": "5 minutes",
  "stopAfter": "30 minutes"
}
```

```json
{
  "docker": {
    "image": "my-comfyui",
    "options": [
      "--gpus",
      "all",
      "--volume",
      "/home/me/models:/comfyui/models",
      "--volume",
      "/home/me/output:/comfyui/output"
    ]
  }
}
```

```sh
export COMFY_LOCAL=~/comfy.json
comfy run workflow.json   # starts ComfyUI if it does not run
comfy up                  # starts it ahead
comfy down                # stops it now, whoever uses it: their next run starts it again
```

| Setting          | What it is                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `folder.path`    | The folder with ComfyUI's `main.py`. A relative path starts at the file's folder                                                           |
| `folder.python`  | The Python to run it with. Without it, the one in the folder's `.venv` or `venv`, or else `python3`                                        |
| `folder.args`    | ComfyUI's own arguments                                                                                                                    |
| `docker.image`   | An image that is on this computer                                                                                                          |
| `docker.options` | What `docker run` gets before the image: the GPU, and a folder for all that should stay, as the container is removed before the next start |
| `docker.args`    | What it gets after the image, in place of the image's own command. For an image whose entry point passes arguments on                      |
| `port`           | Where to use it, 8188 by default. The network does not reach it there                                                                      |
| `unloadAfter`    | How long after the last prompt or call the models leave the memory, 5 minutes by default                                                   |
| `stopAfter`      | How long after its last use ComfyUI stops, 30 minutes by default                                                                           |
| `startTimeout`   | How long it may take to start, 5 minutes by default                                                                                        |

`COMFYUI_URL` and `COMFY_HOST_URL` name a server, and come before `COMFY_LOCAL`. `comfy mcp` starts ComfyUI at
the first tool call that needs it, or as it starts when it is given workflows, whose inputs it asks ComfyUI
about. `comfy serve` starts it at the first call too.

A ComfyUI that runs already keeps the settings it was started with, also when another file or program asks for
others at the same port.

## From a program

```ts
import { LocalComfy } from "effect-comfy/local"

const local = LocalComfy.folder({ path: "/home/me/ComfyUI" })
const Comfy = ComfyClient.layerFromConnection.pipe(Layer.provide(LocalComfy.layer(local)))
```

`layer` starts ComfyUI before the program begins, and fails with the reason when it cannot. `layerLazy` starts
it at the first call, for a program that goes on for long and may not need it. With both, a call after ComfyUI
has stopped starts it again.

## What counts as use

ComfyUI stays while something is in its queue, a program has a session of single nodes open, or somebody is
connected to its WebSocket: its editor in a browser, or a program that runs a workflow or listens, and for a
minute after. Each call to ComfyUI and each prompt starts both times over.

Some calls are only about the ComfyUI that runs. They never start one, are no use by themselves, and fail while
ComfyUI is stopped: following a prompt that is queued already (`WatchPrompt`), the checks on a prompt or the queue
after the first, a session's calls once it is open, the live types of an editor, and calls marked with
`ComfyClient.ifRunning`, also through a host. Any other call starts it, `Interrupt` and `FreeMemory` too. The
`/readyz` of `comfy serve --health-endpoints` says that it is not ready while ComfyUI is stopped: ask `/healthz`
whether to send it calls.

A pool (`effect-comfy/pool`) listens to its ComfyUIs all the time, so one that it uses never stops.

A ComfyUI that somebody started some other way is used as it is, and never stopped.

What ComfyUI keeps in memory is gone once it stops: its history, and the values of single nodes. In Docker,
so is every file it wrote outside a mounted folder.

## How it works

**The part that knows when ComfyUI is idle is in ComfyUI.** It sees the queue and who is connected, and goes on
when the program that started it ends, so there is no process of ours to keep running. It is the
`effect-comfy-bridge` add-on. The npm package has a copy, and ComfyUI loads it from there through
`--extra-model-paths-config`, so nothing is written in your installation. Two variables give it the times
([its README](../comfyui/effect-comfy-bridge/README.md)). It ends ComfyUI as Ctrl-C does.

**A program greets ComfyUI first**, with `POST /effect_comfy/greet`. The answer says that it stays for at least
`stopAfter`, or that it is about to stop, which nothing takes back. Then the program waits for its end and
starts the next one. All this is decided on ComfyUI's event loop, so a greeting never falls between the
decision to stop and the stop.

**The library gives no prompt to a second ComfyUI by itself.** The greeting goes ahead of a request, at most every five seconds, and
the request itself is sent as to any ComfyUI. When the answer to a prompt is lost, the library looks whether ComfyUI
has it before it sends it again. Neither starts a ComfyUI, since a new one would not know the prompt and run it once
more. The run fails instead, and running it again is up to you.

**One ComfyUI per port, also when programs start at once.** Docker gives a container's name,
`effect-comfy-<port>`, to one of them. In a folder, `on_demand/start.py` holds a lock on
`~/.local/state/effect-comfy/comfyui/<port>.lock`, which ComfyUI inherits and the system frees when it ends,
however that happens. A program that a custom node started can keep the lock for longer: it is ended after three
seconds, or named in the error when it cannot be. The programs that come second wait for the first one's ComfyUI.

**The log** of the last ComfyUI is kept until the next one starts: `docker logs effect-comfy-<port>`, or the
`.log` beside the lock. When ComfyUI ends before it is ready, the error has the last lines.

## What to know

- It needs Linux or a Mac, and ComfyUI 0.46 or newer. On a Mac, Docker gives ComfyUI no GPU, so use a folder there.
- If you copied `effect-comfy-bridge` into ComfyUI's `custom_nodes`, replace it with the new version or delete it.
  ComfyUI loads that copy first, and with the one of 0.0.9 or older the start fails with `WithoutAddOn`.
- For up to five seconds after ComfyUI was stopped by hand or crashed, a call can fail instead of starting it.
- An image whose start script ignores its arguments never gets the add-on. The start then fails with
  `WithoutAddOn`, and the container is stopped again, since nothing else would. Give such an image its whole
  command in `docker.args`.
- Every user of this computer can use ComfyUI, as with one you start yourself, and in Docker so can the other
  containers on its network. Leave `--network host` out of `docker.options`: it opens ComfyUI to everyone who
  reaches this computer over the network.
