# Running single nodes: `effect-comfy/session` and `effect-comfy-bridge`

A program can call one node, look at what came out, decide in ordinary code what to do next, and go
on from there while the models stay loaded. The package's README shows how to use it. This says how
it works and why, for whoever changes it.

There are two halves, which change together:

- `packages/effect-comfy/src/session/` is the library's: `NodeSession`, its errors, and `ValueInfo`.
- `comfyui/effect-comfy-bridge/` is a small Python add-on in ComfyUI, which holds the values. A ComfyUI that
  `effect-comfy/local` starts has it without installing it ([on-demand.md](on-demand.md)).

## A step is a prompt

ComfyUI runs the nodes itself, through its own queue. `internal/assemble.ts` turns each call into a
small prompt, and `POST /api/prompt` queues it:

| Node               | What it does                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `EffectComfyValue` | Gives a value the session holds to the nodes that read it                                                                             |
| the program's own  | What was called, and what it reads that the session does not hold                                                                     |
| `EffectComfyKeep`  | Holds one output, under the step's id, the node's place and the slot                                                                  |
| `EffectComfyStep`  | Ends the step. The keepers are chained to it, so ComfyUI checks them as one: a wrong input stops the whole step before any of it runs |

A prompt that uses these nodes needs the session's key in `extra_data`. The add-on takes the key out
before ComfyUI stores the prompt, since `/queue` and `/history` show `extra_data` to everyone. It also
writes in `EffectComfyStep` which prompt it let in. A program can use a step's name again in a later
session, and a prompt that a stranger queued under that name before must not read the new values.

## Once, and not twice

- **ComfyUI's cache would skip a node** that is equal to one it just ran, so a second call of a
  random node would give the first one's result. A node that nothing else in the step makes new gets
  an extra input, `effect_comfy_call`, that no other call has. ComfyUI's cache compares it, and does
  not pass it to the node. Only the nodes that need it get it, because a custom node that takes any
  input, as some switches and loaders do, is passed this one too.
- **ComfyUI queues the same prompt id twice** when it is posted twice, and a client that lost the
  answer to `POST /api/prompt` has to post again. The add-on lets each step in once. The second post is
  turned away, and the library follows the first.
- **A node that was run is not run again when it is read.** Its values are held, so a later step that
  reads the node itself uses those. Once they are released that fails with `ValueNotHeld`: running a
  node again could cost money, or give another picture, and nothing in the program says to. For the
  same reason it fails for an output that was not asked for when its node ran: after
  `run(loader.CLIP)`, reading `loader.MODEL`. Ask for the node itself, which holds every output, or
  for both outputs in one step. `report` holds none.
- **ComfyUI leaves out a node that nothing reads**, without an error, unless its class is an output
  node. The library asks ComfyUI about the class of such a node, once, and fails with
  `NotAnOutputNode` before anything runs. Of a class that ComfyUI replaces (`GetNodeReplacements`), it
  asks about the new one, which is what runs. A class whose definition fails is left out in the same
  way, where one that ComfyUI neither has nor replaces is refused. The library refuses both, as ComfyUI
  does the second (`PromptValidationError`, `missing_node_type`).
- **`promptId` makes two calls one.** A program that may ask again, after a lost connection or from
  another try of its own, gives one. A step that was interrupted or refused is over, and its id fails
  with `PromptIdUsed`. What the add-on holds of a step that ended is given at once, also when ComfyUI's
  history no longer has the prompt. What nodes report, and how a node without outputs ended, is only in
  the history, so those then fail with `PromptNotFound`. A call that fails lets go of the step only when
  no other call has its values or still waits for it.

## When a value leaves the memory

A value that is released, or whose session ends, can be reached by nobody from then on. It leaves the
memory a little later, on ComfyUI's worker thread, before the worker takes its next prompt
(`bridge/leaving.py`). ComfyUI goes through its list of loaded models by position, and a model that is
freed takes itself off that list. When that happens on another thread while a prompt loads or unloads
models, the prompt fails with an `IndexError`, and it can be anybody's.

ComfyUI offers custom nodes nothing for that moment, so the add-on stands in front of the prompt
queue's `get`, which the worker calls after every prompt, and wakes a worker that waits by setting a
flag, as `POST /api/free` does. It holds no lock of ComfyUI's while a value goes. A route that looks at a
value hands its reference over in the same way, since the session can end meanwhile.

## What a program gets

An `INT`, `FLOAT`, `STRING` or `BOOLEAN` comes back as it is, and everything else as a `Held`, which is
also a `Graph.Output` of the node that gave it. That is what makes `Graph.compile` able to turn what
was found into an ordinary workflow. A node can give something else than its class says: a list, nothing,
or an integer past what a `number` holds. `run` then fails with `UnexpectedValue`, and `hold` with the
same `promptId` gives the reference without running anything.

## Why not through a host or a pool

A value is in the memory of one ComfyUI. A pool sends each prompt to the server that suits it, and
sends it to another when that one fails, which would run a node again without the values it reads. A
host shares one connection between callers who must not reach each other's values. So `NodeSession`
needs a `ComfyConnection`, which neither gives, and using one is a type error. Give
`ComfyConnection.layer` the address of the server itself, also when that server is in a pool.

## What to know

- A session tells ComfyUI every third of its `lease` that it is there. When the program is killed,
  the add-on lets go of its values when the lease ends.
- A value that is released while a prompt runs stays in the memory until that prompt is over.
- ComfyUI's own cache keeps the outputs of the last prompt it ran, so the memory of a released value
  can stay in use until one more prompt has run or ComfyUI was told to free its memory.
- ComfyUI checks a node with no outputs by itself, not with the rest of the step. When ComfyUI queues a
  step without such a node, the library cancels it, but what is in front in the queue can already have
  started. A paid node belongs in a step of its own.
- A session that is used after its scope closed fails with `SessionEnded`, as one that ComfyUI let go of
  does. What the scope itself does as it closes can still use it.
- A picture given as a `MASK` is its red channel, as `LoadImageMask` reads the file with `channel: "red"`,
  which is what `Graph.compile` writes for it.
- Pictures go over in 8 bits a channel. A value that needs all its bits stays in ComfyUI, as a `Held`.
- A picture that a node saves during a session has the step's prompt in its metadata, not the workflow
  that `Graph.compile` gives.
- A custom node that checks its own inputs (`VALIDATE_INPUTS` with `input_types`) sees the type `*` for
  a held value.

## Tests

`test/session/` runs the library against `FakeBridge`, a fake of the add-on, with ComfyUI's cache
(`cachingRunner.ts`) in front of its nodes (`nodes.ts`). The add-on has tests of its own, with and without a real ComfyUI, which its README
says how to run. `test/session/wire.test.ts` reads answers recorded from the real add-on. Nothing in
the repo runs the two halves together, so when you change `internal/wire.ts`, `internal/assemble.ts`
or `bridge/routes.py`, try the library against a ComfyUI that has the add-on.
