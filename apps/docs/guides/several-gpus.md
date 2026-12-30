---
title: Use several GPUs as one
summary: Send work to a pool of ComfyUIs. Each prompt finds a server, and the work goes on when one of them is gone.
section: When others depend on it
next: stop-and-retry, when-a-run-fails
---

::Result{file="away"}

Two machines make six pictures here. One of them goes away in the middle, and the other one makes what is missing.

You need this when you have more than one ComfyUI: several cards in a machine, several machines, or rented pods. Each has its own queue, history and folders, and none knows of the others. A pool puts them behind one `ComfyClient`. Your program says what to make, and the pool finds a server for it.

It doesn't make one picture faster. A prompt runs on one server from beginning to end. Many pictures are done sooner.

## Put them in a pool

::Program{file="pool"}

`ComfyBackends.layer` takes your servers, each with a name that you choose. `ComfyPool.layerComfyClient` makes one `ComfyClient` of them, so `paint` is written as for a single ComfyUI.

A `Run` goes to the server that has the least to do, and prompts from other programs count too. `concurrency` is what keeps both busy: if you ask for one picture after the other, only one server works at a time. Twice as many as there are servers is a good start. Then each has one to work on and the next one waiting.

What you upload is copied to the server that needs it. Load it by the name that `UploadImage` answers with: when another file has yours, on any server, the pool adds letters and digits to it. If the pool doesn't know a file that a workflow loads, say because your program started again, it asks the servers who has it. When two of them have a different picture under that name, the run fails and says so. What a server made stays there. Each output says in `backend` which server that is, so give `GetImage` the output as it is, and it asks the right one.

Give each picture a `filename_prefix` of its own, as `workflow.ts` does. Every ComfyUI counts its files from 1, so with the same prefix two servers both make a `picture_00001_.png`. The pool tells them apart, but your folder doesn't: the second would replace the first.

For several cards in one machine, start a ComfyUI for each: `python main.py --cuda-device 1 --port 8189`.

## When a server goes away

::Program{file="away"}

After a second nobody can reach `gpu-1`. The pool notices that the connection is gone and gives new prompts to `gpu-0`. The two that `gpu-1` already had fail with a `ComfyRequestError`.

The pool doesn't move them, because it can't know what became of them. Perhaps the machine is off. Perhaps only the network is, and `gpu-1` goes on painting. Look at its time below the code: that is what happens here.

So trying again is up to you. Each try is a new prompt, and goes to a server that answers. You get every picture, but some are made twice.

The retry is around the download as well. A picture is only on the server that made it, so if that one goes away before you have the file, it has to be made again.

The times in `server` are short, so that you don't have to wait. Without them, `Run` gives up on a silent server after 30 seconds.

## Never make one twice

::Program{file="once"}

Give the prompt an id, and each try goes back to the server that has it, even if another one is free. Now every picture is made once, and two of them wait until `gpu-1` is back.

You risk one or the other: to pay twice, or to wait in vain. Decide which is worse:

| Each try has     | How often it runs                | If its server never comes back |
| ---------------- | -------------------------------- | ------------------------------ |
| The same id      | Once at most                     | You don't get it               |
| A new id or none | At least once, and perhaps twice | Another server makes it        |

For a small picture take no id. For a video that takes an hour, wait for its server with the same id, and take a new one only when you have given up on it.

"Once at most" holds as long as both sides remember the prompt:

- The pool does for a day, in memory. When your program starts again, the pool looks in the queues of its servers and finds what still waits or runs there, before it takes a prompt with an id. It asks each server once and gives it five seconds: one that doesn't answer may still have the prompt, and then it runs twice. The pool doesn't know a prompt that has ended by then, so a `Run` with that id may go to another server. `WatchPrompt` asks all of them and queues nothing. Or keep the list on disk: give the pool `PromptDirectory.keyValueStore()` as its `promptDirectory`.
- ComfyUI does until it starts again. A try after that queues the prompt anew, on the same server.

## Let servers come and go

::Program{file="join"}

The pool looks after its servers when your program starts, and every 15 seconds. That leaves a gap: a prompt sent before a server that is off is known to be off may still go there, and fails after 10 seconds.

Here the pool begins empty instead, and a server joins when it answers. `gpu-1` starts two seconds late and still makes two of the pictures. `join` waits for a server, here for up to an hour, and the pool works without it meanwhile. With `warmup` it also runs a workflow first, so the models are loaded before the first prompt comes.

Until the first one has joined, a `Run` fails at once with status 503. `isTransient` is true for that, so the retry in `paint.ts` covers it. And a server that joins gets only new prompts, not those that wait elsewhere. That is one more reason not to send everything at once.

Before you turn a machine off, call `PoolLifecycle.leave`. The server gets nothing new, and `leave` waits until it has finished what it has. Get your files first: they go with the machine.

## Keep a model on its server

::Program{file="model"}

Loading a model often takes longer than making a picture with it. The server with the least to do may be one that has to load it first.

`ComfyRouter.consistentHash` sends all prompts with the same model to the same server. Below the code you see that each server loads one model, once.

It doesn't look into the memory of the servers. It works out a server from the names of the model and its text encoders in the workflow, and always comes to the same one. A LoRA or a VAE changes nothing. When that server has clearly more to do than the others, the prompt goes to another one after all, which then loads the model too.

By chance two models can get the same server. If you want to decide it yourself, use tags.

## Choose the server yourself

::Program{file="choose"}

Your servers don't need the same models and custom nodes. If a prompt comes to one without the model, ComfyUI refuses it, and the pool gives it to the next. Only when no server has it does the `Run` fail, with a `PromptValidationError`.

The pool doesn't remember who lacked what, so it may try the wrong server first each time. If you know where a model is, tell it. `tags` are words of yours for a server, and `PoolRouting.withTags` sends a call only to servers that have all of them. Here each model is a tag, and `gpu-1` has no SDXL. What a card can do makes a good tag too, such as `24gb`.

`PoolRouting.withBackend` asks one server by its name. Some calls need that, since they are about one machine: `GetSystemStats`, `FreeMemory`, `ClearQueue`, and all that has to do with saved workflows. A `Run` in it goes to that server or fails.

## One pool for all your programs

```sh beside
$? export COMFY_HOST_TOKEN=$(openssl rand -base64 32)
$? export COMFY_BACKENDS=gpu-0=http://gpu-0:8188,gpu-1=http://gpu-1:8188
$? npm install --global effect-comfy-cli
$? comfy serve --port 8200
$$ comfy serve --port 8200 --backend gpu-0=$COMFYUI_URL --backend gpu-1=$COMFYUI_URL &
$$ cp $SITE/samples/files/poster.json .
$ COMFY_HOST_URL=ws://127.0.0.1:8200/rpc comfy run poster.json --out . | tail -n 1
```

You don't have to write a program for this. `comfy serve` is a pool that runs on its own, and others call it as if it were one ComfyUI. Do that when several programs use the same servers: then one place knows where every prompt is. It keeps that on disk, so it knows it after a restart too. `--prompt-directory` says where.

`COMFY_HOST_URL` sends every `comfy` command there. In a program of yours, `ComfyClient.layerRemote` takes the place of the pool. It wants the same address as `url` and the `token`, and `paint` stays as it is.

`--routing consistent-hash` keeps models on their servers. Tags go into a file for `--config`. To update a server, take it out with `comfy backends drain-backend --backend-id gpu-1 --yes`, and put it back with `undrain-backend`.

## What happens when

| What happens                                | To the prompt                     | To your program                                          |
| ------------------------------------------- | --------------------------------- | -------------------------------------------------------- |
| The pool knows that a server is away        | Another one gets it               | Nothing                                                  |
| A server is off, and the pool doesn't know  | It is never queued                | `ComfyRequestError` after 10 seconds                     |
| A server lacks a node                       | Another one gets it               | Nothing                                                  |
| A server lacks a model                      | It is refused                     | `PromptValidationError`                                  |
| A server goes away with a prompt of yours   | It goes on, if the machine does   | `ComfyRequestError` after 30 seconds                     |
| A server goes away before you have the file | It is done, and the file is there | `GetImage` fails with a `ComfyRequestError`              |
| You try again without an id                 | Another server gets a new one     | You get a picture, and it may be made twice              |
| You try again with the same id              | It isn't queued a second time     | You wait for the server that has it                      |
| No server answers                           | It is never queued                | `ComfyRequestError`, with status 503 once the pool knows |

## What can go wrong

- **One server does everything.** Your program asks for one picture after the other: raise `concurrency`. Or the others don't answer: a server the pool knows to be well comes before one it knows nothing of. The pool asks all of them at the start, and every 15 seconds.
- **Several ComfyUI servers have a file of that name, which may differ.** The pool doesn't know whose you mean. If a workflow loads a picture you uploaded, upload it again and load it by the name that `UploadImage` gives you. If you ask for a picture that was made, give `GetImage` the output of the run, with its `backend`.
- **A picture is missing from your folder.** Two servers made a file of the same name, and the second replaced the first. Give each picture its own `filename_prefix`.
- **GetSystemStats requires x-comfy-backend.** This call is about one server. Say which, with `PoolRouting.withBackend`.
- **Nothing gets better with more tries.** With an id, every try goes to the same server. If that one is gone for good, take a new id.
