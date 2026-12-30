# effect-comfy-bridge

A small add-on for [ComfyUI](https://github.com/comfyanonymous/ComfyUI). With it, a TypeScript program
that uses the [`effect-comfy`](https://github.com/mannyc2/effect-comfy) library can run one node at a time, look at what came out, and go on from
there, while the values (models, latents, pictures) stay in ComfyUI's memory. It also notes what each run did
inside ComfyUI, so that you can see where its time went.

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
  pictures, to say that a program is about to use ComfyUI, and to ask what a run did.
- **Notes of the last 50 runs**, described below.

While no program uses it, it does nothing but that look and its notes, and finds nothing to let go of.

## What it notes of each run

ComfyUI tells whoever follows a run which node is at work, and no more. The add-on also notes

- when each node began and ended, and each of its steps,
- which models were loaded for it, how long that took, how much of each fitted, and which had to go for them,
- whether ComfyUI had a node's result before, and when it dropped it,
- what ComfyUI was busy with meanwhile: reading a model's file, moving it, a download, compiling, waiting for an
  answer from elsewhere,
- how much came from the disk for each node, and for how long it came (on Linux),
- the least memory that was free, the computer's and an NVIDIA GPU's.

`comfy run` puts the notes into its record of the run, and `comfy trace show` says in words where the time went, such as
"38 of 51 seconds went on loading a model that ComfyUI had just dropped from memory". A program of your own
asks with `POST /effect_comfy/runs/look` and `{"prompt": "<the prompt's id>"}`.

**It never holds up a run.** It listens where ComfyUI lets others listen (a `ProgressHandler`), stands in front of
the function that loads models and the one that empties the cache, and calls them as they were called. What takes
longer to find out, a thread of its own does: 20 times a second it looks which function ComfyUI's worker is in. It
stops for the rest of a run in which the add-on, on that thread and on ComfyUI's worker, takes more than a hundredth
of the time. On an RTX 4090 all of it together took 5 milliseconds of a run of 1.6 seconds, and 30 to 46 of one that
loaded its model for 10 seconds.

**It never breaks one.** Where a ComfyUI is made differently, that part of the notes is missing. A part that fails once is
off from then on, which ComfyUI's log says, and the run goes on. `EFFECT_COMFY_WATCH=0` in ComfyUI's
environment switches off all of it.

**What is in the notes** are numbers, the names of ComfyUI's own model classes (`Flux`), and the ids of nodes and prompts:
no text, no setting and no file's name. They are in memory only. Whoever can reach ComfyUI can ask for
them, as they can ask ComfyUI's own `/history` for every prompt with all its texts.

## A close look at a few steps

A prompt can ask for more: every operation that the GPU ran in two steps of its first sampler, by PyTorch's own
profiler. `comfy run --profile` asks for it, and any client can, with `"effect_comfy_profile": 2` in the
prompt's `extra_data` (4 steps at most). The notes then have `profile`: how long the GPU computed, only copied and did
nothing, how often each operation ran and how long that took, and the first 10,000 of them one by one.

- **Nobody asks, nothing happens.** The profiler isn't even imported.
- **What it costs**, measured on an RTX 4090 with a run of 1.55 seconds: 0.05 to 0.09 seconds more, the same picture bit
  for bit, and about 100 KB of notes. ComfyUI keeps about 65 MB of memory and 13 MB of the GPU's from the first look on,
  and no more with later ones.
- **When it doesn't look**, `profile` says why in one word: no NVIDIA GPU, no sampler with more than one step, less than
  1.5 GB of memory free, another profiler that is on, or a step that goes through the model more than 16 times, which
  would fill the memory. The run goes on in each case. Samplers that a custom node brings along instead of using ComfyUI's
  are not seen.
- **It begins after the sampler's first step**, since the model comes in with that one, and ends after two more. With a
  sampler that was interrupted there is nothing to tell.
- **What is in it** are the names of operations of PyTorch, ComfyUI and well-known libraries (`aten::mm`). Any other is
  `other`, such as one that a custom node made.
- ComfyUI's log has one line of PyTorch's own the first time, `External init callback must run in same thread as
  registerClient`. It means nothing here.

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
| `bridge/watching.py` | What a run did, noted as it happens                             |
| `bridge/looking.py`  | The thread that looks at what ComfyUI is busy with              |
| `bridge/profiling.py` | A close look at a few steps, when a prompt asks for it         |
| `bridge/hooks.py`    | Where in ComfyUI the notes come from                            |
| `bridge/idle.py`     | When a ComfyUI started on demand unloads its models, and ends   |
| `on_demand/start.py` | Starts ComfyUI from a folder so that it goes on, and stops it   |
| `on_demand/paths.yaml` | Has ComfyUI load this add-on from here                        |
| `bridge/install.py`  | Adds all this to ComfyUI. Only it and `hooks.py` import ComfyUI's own |

`PROTOCOL` in `bridge/version.py` goes up when an older library and this add-on would misread each other.
