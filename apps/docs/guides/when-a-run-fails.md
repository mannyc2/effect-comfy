---
title: When a run fails
summary: Know what went wrong from the error alone, and do something about it in your program.
search: errors, exceptions, catch, crash, out of memory, OOM
messages: CUDA out of memory, allocation on device, prompt outputs failed validation, value not in list, required input is missing, node not found, the custom node may not be installed, cannot execute because node does not exist, exception during processing, Traceback (most recent call last), ComfyUI Error Report, Error Details, Node ID, Node Type, Exception Type, Exception Message, Stack Trace, RuntimeError, ValueError, KeyError, TypeError, AttributeError, ModuleNotFoundError no module named, mat1 and mat2 shapes cannot be multiplied, expected all tensors to be on the same device, given groups=1 weight of size expected input to have channels but got channels instead, size mismatch, fetch failed, WebSocket connection failed, unable to connect, connection refused, ECONNREFUSED, ENOTFOUND, ETIMEDOUT, socket hang up
section: Runs you can rely on
next: stop-and-retry, test-without-a-gpu
---

::Result{file="memory"}

A run can fail in three ways: ComfyUI can't be reached, it refuses the workflow, or a node breaks. For each there is an error with its own name, and in it is what you need to act. The compiler knows which errors a call can have, so you never guess. If you have one before you, look it up in [the table](/guides/when-a-run-fails#which-error-is-it).

`workflow.ts` paints a lighthouse. It takes the name of a checkpoint, and a size. Its `nodes.ts`, and `comfy.ts`, are those of [Get started](/guides/get-started).

## Tell errors apart

::Program{file="tags"}

`Effect.catchTags` takes a function for each error by its name. What you handle is gone from the type of the effect, and what you don't is still in it. So your editor tells you what is left.

`formatValidationError` writes the whole report as text, for a log or a terminal.

## Read what ComfyUI refused

::Program{file="refused"}

ComfyUI looks at a workflow before it runs it. If a value doesn't fit, it queues nothing and says which node is wrong. You get that as data too:

- `invalidChoices` has the value that isn't in a list, and what is, unless the list is long.
- `missingInputFiles` has the files that aren't in the `input` folder.
- `missingNodeClasses` has the first node that isn't installed. ComfyUI looks no further.

To hear of it before you queue, use `ComfyPreflight`, as [write a workflow](/guides/write-a-workflow#mistakes-that-only-your-comfyui-knows) does.

## Do something about it

::Program{file="memory"}

A node that breaks gives you a `RunFailed`: the node, its class, and what Python said. Often the GPU has no memory left, for instance because models from earlier runs are still in it. `isOutOfMemory` knows the ways in which that is said.

Here the program has ComfyUI throw out what it holds, and runs the workflow once more.

## Do it for every run

::Program{file="layer"}

You don't want to write that around each run. `layerReplacing` puts your own `Run` in front of the client's. All calls go through it, and `picture` doesn't know.

The second run has no `promptId`, since a prompt that failed stays failed. For the same prompt again you need a new id, as [stop and retry](/guides/stop-and-retry) explains.

`RunTemplate` queues on its own and doesn't go through your `Run`. If you use both, replace both.

## Wait for ComfyUI to start

::Program{file="ready"}

ComfyUI answers only when it has loaded all of its nodes, which takes a while with many custom nodes. `waitUntilReady` asks until it does. Give it `nodeClasses`, and it also makes sure that the nodes you need are there.

`ComfyLifecycle.layer` does this for a whole service: it waits, can run a small workflow so that the models are loaded, and lets the queue run empty before it stops.

## Which error is it?

| Error                   | It means                                                                                                | What helps                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `ComfyRequestError`     | No answer, or not a good one. `reason` says which: `ComfyUnreachable`, `ErrorStatus` or `InvalidAnswer` | Try again if `isTransient` says so  |
| `PromptValidationError` | ComfyUI refused the workflow, or what you gave isn't one                                                | Change the workflow                 |
| `RunFailed`             | A node broke                                                                                            | Read `message`, and `isOutOfMemory` |
| `RunInterrupted`        | Someone stopped it while it ran                                                                         | Ask, or run it again                |
| `PromptNotFound`        | It was taken out of the queue, or ComfyUI started again and forgot it                                   | Run it again. The same id will do   |
| `TemplateInvalid`       | A name or a value doesn't fit the saved workflow                                                        | `problems` has each of them         |

[All errors](/reference/errors) are in the reference, with the calls that can fail with them.

## What can go wrong

- **The error doesn't say enough.** `GetJob` with the error's `promptId` has the whole Python traceback, in `executionError.traceback`. `SubscribeLogs` with `backlog: true` gives you ComfyUI's console, with the last of what it wrote before.
- **It fails again each time.** Out of memory with nothing else loaded means that the picture is too large for this GPU, or the model is. Make the picture smaller and upscale it after.
- **It fails only sometimes, and you have several servers.** One of them may lack a node or a model. Ask one alone with `PoolRouting.withBackend`.
