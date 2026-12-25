# effect-comfy-bridge

A small add-on for [ComfyUI](https://github.com/comfyanonymous/ComfyUI). With it, a TypeScript program
that uses the [`effect-comfy`](https://github.com/mannyc2/effect-comfy) library can run one node at a time, look at what came out, and go on from
there, while the values (models, latents, pictures) stay in ComfyUI's memory.

## Install

Copy this folder, `effect-comfy-bridge`, into ComfyUI's `custom_nodes` folder and restart ComfyUI. It
needs nothing from outside the folder, and no other Python package. It is tested on ComfyUI 0.46.0, 0.46.4, 0.48.0 and 0.50.0.

## What it adds

- **Three nodes**, which the library puts in the prompts it queues: one gives a value the program
  holds, one holds a value, one ends the step. ComfyUI's own queue runs them with the program's nodes.
  The editor leaves them out of its node list.
- **A look at each prompt as it is posted.** A prompt that uses these nodes gets in only with the key of
  an open session, and only once per step, so a client that lost ComfyUI's answer can send it again. All
  other prompts pass unchanged.
- **A step before ComfyUI's worker takes a prompt**, in which it lets go of what programs released.
- **Routes under `/effect_comfy`**, to open and close a session, to ask what a value is, to read and give
  pictures, and to say that a program is about to use ComfyUI.

While no program uses it, it does nothing but that look, and finds nothing to let go of.

## In a ComfyUI that is started on demand

The library also starts a ComfyUI when a program needs one (`effect-comfy/local`), and gives it this
add-on without installing it: `--extra-model-paths-config` with `on_demand/paths.yaml` has ComfyUI load it
from where the library is. When the variables `EFFECT_COMFY_UNLOAD_AFTER` and `EFFECT_COMFY_STOP_AFTER` give
two times in seconds, as they do then, the add-on has ComfyUI

- take its models out of the memory that long after the last prompt,
- end that long after its last use: nothing in the queue, no session open, and neither a program nor the
  editor connected.

Without the variables, as in a ComfyUI you start yourself, it does neither. A ComfyUI that finds the add-on
in its `custom_nodes` folder too uses the first copy it loads.

## When values are released

A program's values go when it releases them, when it closes its session, and when it has not been heard
of for as long as its lease says (10 seconds to 24 hours, which the program picks). They are in memory
only, so restarting ComfyUI releases everything.

From then on nobody can reach them. While ComfyUI runs a prompt, anybody's, they stay in the memory
until it is over: freeing a model beside a running prompt can make that prompt fail.

ComfyUI's own cache also keeps the outputs of the last prompt it ran, as it does for every prompt. So the
memory of the last step is free once ComfyUI has run one more prompt, or was told to free its memory.

## Who can reach what

ComfyUI has no accounts: whoever can reach its port can queue prompts, and can open a session here. What
the add-on makes sure of:

- A session's values are reached only with its key, 32 random bytes that are never in the queue, the
  history or a URL. The names of steps and values are in the queue for everyone to see, and open nothing.
- It answers no web page, not even one that ComfyUI's `--enable-cors-header` lets in: it refuses every
  request that carries the headers a browser adds.
- A caller can name only what its own session holds. No route takes a path, a class name or code, and
  none writes a file. Pictures are read as PNG, JPEG or WEBP and nothing else, and one with more pixels
  than 8192x8192 is refused before it is decoded.
- At most 100 sessions are open at once.

A step's plain inputs (a prompt's text, a seed) and a failed node's error are in ComfyUI's queue and
history, as they are for every prompt.

## Working on it

It is a Python project of its own in the effect-comfy repository, managed with
[uv](https://docs.astral.sh/uv/). Run these in this folder; the repository's own checks leave it alone.

```sh
uv run pytest                          # the parts, without ComfyUI
uv run pytest -m comfyui -k "none]"    # in a real ComfyUI in Docker, with one of its caches
uv run pytest -m comfyui -k on_demand  # one that is started on demand
uv run ruff check . && uv run ruff format .
```

The caches are `default]`, `classic]`, `lru]` and `none]`, and each run can go beside the others.
`COMFYUI_IMAGE` names another image and `COMFYUI_SOURCE` a folder with another version's source.

| File                 | What it does                                                    |
| -------------------- | --------------------------------------------------------------- |
| `bridge/sessions.py` | What programs hold, and which prompts get in                    |
| `bridge/nodes.py`    | The three nodes                                                 |
| `bridge/routes.py`   | The HTTP routes                                                 |
| `bridge/leaving.py`  | How values leave the memory, between two prompts                |
| `bridge/describe.py` | What a value is: shape, range, NaN                              |
| `bridge/pictures.py` | PNG out of a tensor, and a file into one                        |
| `bridge/idle.py`     | When a ComfyUI started on demand unloads its models, and ends |
| `on_demand/start.py` | Starts ComfyUI from a folder so that it goes on, and stops it   |
| `on_demand/paths.yaml` | Has ComfyUI load this add-on from here                        |
| `bridge/install.py`  | Adds all this to ComfyUI: the only file that imports ComfyUI's own |

`PROTOCOL` in `bridge/version.py` goes up when an older library and this add-on would misread each other.
