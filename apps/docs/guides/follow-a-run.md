---
title: Follow a run
summary: What your program hears while ComfyUI works, from the queue to the last file, and how to show it.
search: streams, events, progress, websocket, webhook, callback, polling
section: Runs you can rely on
next: when-a-run-fails, stop-and-retry, show-a-run-in-a-web-page
---

::Result{file="previews"}

A run takes seconds or minutes, and ComfyUI says all along what it is doing. `Run` gives you that as a stream: a value for each thing that happens, in order, until it ends.

If you only want a progress bar, go to [show how far it is](/guides/follow-a-run#show-how-far-it-is).

`workflow.ts` makes a picture in 20 steps. Its `nodes.ts`, and `comfy.ts`, are those of [Get started](/guides/get-started).

## Hear all of it

::Program{file="events"}

First the run is queued, then it starts, then each node is on. A node that works in steps, as a sampler does, tells how far it is. At the end comes `Succeeded` with all the files, or the stream fails.

ComfyUI reports steps twice, by two kinds of message, and you get both: `Progress` is about one node, `ProgressState` about all that have started.

## Pick what you need

::Program{file="match"}

`RunEvent.matchOrElse` takes a function for each event that you care about, and one for the others. The compiler knows what each event has: only `Queued` has a `queueNumber`. It goes up with each prompt, so it isn't how many are before yours. That is in [the queue](/guides/follow-a-run#look-at-the-whole-queue).

`RunEvent.match` wants a function for every event. Then an event that a later version adds is an error until you say what to do with it.

## Show how far it is

::Program{file="state"}

For a progress bar you want to know how things stand, not what just happened. `PromptState.fold` adds the events up, and gives you the whole state after each. While the prompt is `Running` that is how far it is, which node is on and what it is called, and how long it has taken. The other states are `Queued`, `Succeeded`, `Failed` and `Interrupted`, and `PromptState.match` takes a function for each.

It needs the `workflow` to know how many nodes there are, and what they are called.

A state is plain data with a schema, `PromptState.PromptState`, so a server can send each one on to a browser as JSON. [Show a run in a web page](/guides/show-a-run-in-a-web-page) does that.

## See the picture develop

::Program{file="previews"}

With `previews` ComfyUI sends what it has so far, a small JPEG with each step. It is rough at first and gets clearer. `Preview` has its bytes, and the node that it comes from.

They cost bandwidth, so ask for them only where someone looks.

## See where the time goes

::Program{file="times"}

`nodeMs` of a run that `Succeeded` has how long each node took. The nodes that aren't in it had nothing to do, since ComfyUI had their results from before.

The times printed here are made up: a fake ComfyUI answers on this page.

For a service there is `ComfyTrace.run`: it makes a trace of each run, with the wait in the queue and every node in it.

## Look at the whole queue

::Program{file="queue"}

`QueueStatus` tells you who waits, now and after every change, whoever queued it. ComfyUI runs one prompt at a time, unless it was started with `--max-concurrent-workflows`.

You can follow a prompt that is already there too: `WatchPrompt` takes its id, and goes on until it ends. ComfyUI tells its steps only to the one who queued it, so of somebody else's prompt you hear that it is queued, that it runs (`Started` with `found: true`, up to five seconds late) and how it ended.

## What can go wrong

- **RunFailed.** A node threw an error. `nodeId`, `classType` and `message` say which one and why.
- **RunInterrupted.** Someone stopped the prompt while it ran, in the editor or with `Interrupt`.
- **PromptNotFound.** Someone took it out of the queue before it ran, or ComfyUI started again and forgot it.
- **Nothing happens for a while.** The model may still be loading, and its node says nothing meanwhile. On a rented RTX 4090 that took from 7 seconds to a minute, depending on the model. The run hasn't stopped. If the connection drops, the library opens it again, and looks in ComfyUI's history how the prompt went.
- **There are no previews.** ComfyUI makes none unless it is told how: start it with `--preview-method auto`. A newer one also takes it from a single run, as `extraData: { preview_method: "auto" }`.
