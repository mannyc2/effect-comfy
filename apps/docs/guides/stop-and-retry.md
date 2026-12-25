---
title: Stop, retry, and never run twice
summary: What happens to a prompt when your program stops, the network breaks, or you try again.
search: cancel, abort, timeout, resume, restart, crash, overnight, batch, many pictures, idempotent
section: Runs you can rely on
next: test-without-a-gpu, share-one-comfyui
---

::Result{file="again"}

A picture costs GPU time, and a video a lot of it. So two things must not happen: that a prompt goes on when nobody wants it, and that the same one runs twice because somebody tried again. This guide shows what the library does about both, and what is left for you.

`workflow.ts` makes a picture of what a text says. Its `nodes.ts`, and `comfy.ts`, are those of [Get started](/guides/get-started).

## Stop a run

::Program{file="timeout"}

When you stop waiting for a run that you queued, the run stops too. If it is still in the queue it is taken out, and if it is running ComfyUI is told to stop after the current step. You can see it in ComfyUI's time below the code.

It doesn't matter how you stop: with a timeout, with Ctrl+C, or because another part of your program failed. In Effect that is all the same: the effect is interrupted, and cleans up.

A prompt that your `Run` only found, because an earlier try or `QueuePrompt` queued it, goes on. Stop that one with [`Interrupt` or `CancelQueued`](/guides/stop-and-retry#stop-someone-else-s).

## Give the prompt an id

::Program{file="same"}

You can choose the id of a prompt. `Run` looks for the id before it queues anything. If ComfyUI knows it, you follow the prompt that is there, whether it waits, runs, or is long done.

So here are two calls and one run. Make the id once, where the job begins, and give it to every try. Save it before you call `Run`, and your program finds the prompt again even if it was killed in between.

The id has to be a UUID in lowercase, and `ComfySchema.randomPromptId` makes one. `PromptId.make("product-17")` compiles too, but then `Run` dies, and not with an error that you can catch by its tag. If your jobs have names of their own, save the UUID next to the name.

This works for a try that comes after the first has reached ComfyUI. Two at the same moment both find nothing, and both queue. So disable the button while a run starts, or let one place in your program start runs.

## Lose the connection

::Program{file="cut"}

ComfyUI goes on when the network is down. `Run` connects again by itself and goes on where the run is by then. You don't hear what happened meanwhile, but you do get the result: if the run ended while you were away, it is in ComfyUI's history.

You don't have to do anything for that. After 30 seconds without an answer `Run` gives up, with a `ComfyRequestError`. If ComfyUI isn't there when it begins, it gives up after 10.

## Try again

::Program{file="again"}

Now ComfyUI is away for longer than `Run` waits. The times are short here, so that you don't have to wait either.

When `Run` gives up, it leaves the prompt where it is. The next try has the same id, so it finds the prompt, and nothing runs twice. ComfyUI has worked on it all the while.

Retry only what can get better:

- `ComfyRequestError`, if `isTransient` is true: the answer didn't come, or it said "not now".
- `PromptNotFound`: ComfyUI has started again and forgot the prompt. The same id queues it once more.

You also get `PromptNotFound` when someone takes the prompt out of the queue, and then this program puts it back. If people can cancel in your app, note there what they cancelled, and don't try that again.

A `RunFailed` isn't tried again here, because the same id gives the same failure. For another try at that, make a new id.

Say how often with `times`, or your program waits forever for a ComfyUI that is gone. One with many custom nodes can take minutes to start: wait for it with [`waitUntilReady`](/guides/when-a-run-fails#wait-for-comfyui-to-start) before you try again.

## Queue now, collect later

::Program{file="later"}

`QueuePrompt` puts a prompt in the queue and doesn't wait. A `Run` with the same id gets you the result, in the same program or in another one, a second or a day later. All that they share is the id. Keep it in your database, next to what it is for.

ComfyUI runs one prompt at a time, so a long queue makes nothing faster. Two or three at once keep it busy, and fewer are lost when it starts again.

ComfyUI forgets its history when it starts again, and keeps no more than 10,000 prompts. After that, a `Run` with the same id queues the prompt again, even one that had finished. So collect in time, and note what you have collected.

## Stop someone else's

::Program{file="stop"}

`CancelQueued` takes prompts out of the queue, and `Interrupt` stops the one that runs. Whoever waits for them hears of it as an error: `RunInterrupted` for the one that ran, and `PromptNotFound` for one that never did.

`Interrupt` wants to know which prompt you mean, or `{ any: true }`. That way you don't stop somebody else's by accident, when yours has just ended.

## What happens when

| What happens                          | To the prompt                            | To your program                                       |
| ------------------------------------- | ---------------------------------------- | ----------------------------------------------------- |
| You stop a run that you queued        | It is stopped, or taken out of the queue | It ends in order                                      |
| You stop a run that you only found    | It goes on                               | It ends in order                                      |
| Your program is killed                | It goes on                               | A `Run` with its id finds it later                    |
| The connection breaks for a moment    | It goes on                               | You miss some events and get the result               |
| ComfyUI doesn't answer for 30 seconds | It goes on                               | `ComfyRequestError`. A `Run` with its id finds it     |
| You run an id that ComfyUI has        | Nothing is queued                        | You follow the one that is there                      |
| You run an id that was stopped        | It is queued again                       | You follow it                                         |
| You run an id that failed             | Nothing is queued                        | It fails the same way. Take a new id                  |
| Someone takes it out of the queue     | It is gone                               | `PromptNotFound`. A `Run` with its id queues it again |
| ComfyUI starts again                  | It is gone                               | `PromptNotFound`. A `Run` with its id queues it again |

## What can go wrong

- **The same picture costs twice.** The id is made anew for each try. Make it before the retry, not in it.
- **A changed workflow gives the old picture.** You changed the workflow and kept the id. An id stands for one prompt.
- **A prompt goes on although your program is gone.** It was killed, and had no time to clean up. Look at `GetQueue`, and cancel what nobody wants.
