---
title: Make many pictures
summary: Start a long list in the evening and find the pictures in the morning, even if your program, ComfyUI or the network went down.
search: overnight, batch, bulk, many pictures, list, folder of photos, queue, unattended, resume, dataset
section: Runs you can rely on
next: several-gpus, stop-and-retry, when-a-run-fails
---

::Result{file="crash"}

You have a list of a hundred pictures to make, and a night to make them in. By morning ComfyUI may have crashed, the network may have been down, and one of the pictures may be too large for the card. You want to find all the others, none of them twice, and a word on each that is missing.

The program for that grows here in four steps. It uses `nodes.ts` and `comfy.ts` from [Get started](/guides/get-started). Put three more files next to them: `night.ts`, `workflow.ts` and `jobs.json`. You see them at the top of the program below, and a click on a name opens the file.

`workflow.ts` says how a picture is made. Put one of your models at `ckpt_name`. `jobs.json` is the list: each picture has a name, a text and a size.

## Go through the list

::Program{file="list"}

Run it with `node night.ts`. It makes one picture after the other, and saves each in the folder `pictures`, by its name in the list.

It leaves out what is there already. So you can stop the program and start it again, or add a picture to the list, and it makes only what is missing.

`KeyValueStore` keeps values by name. With `layerFileSystem` it is a folder, and each value is a file in it.

## Go on when one fails

::Program{file="fails"}

Add a picture to `jobs.json`, after `storm`, that is too large for the card. If yours can make this one, double both numbers:

```json
"planet": {
  "text": "a planet with rings",
  "width": 3072,
  "height": 2048
},
```

ComfyUI runs out of memory, and the first program would end there. This one writes down why, in `pictures/planet.txt`, and goes on with the next. Delete that file when you want it to try again.

`RunFailed` says that a node failed, and `PromptValidationError` that ComfyUI refused the workflow. Both are about this one picture. Any other error still ends the program.

`concurrency: 2` keeps two pictures in ComfyUI's queue. It begins with the second while your program still fetches the first, so the GPU doesn't wait for you.

## Give each picture an id

::Program{file="kill"}

This program is killed after a few seconds, and started again. ComfyUI doesn't notice, and goes on with the two pictures that it has. The last program would now queue both once more.

So `store.ts`, a new file next to `night.ts`, gives each picture an id. It saves the id in a file such as `pictures/storm.id` before anything is queued. After the second start `Run` finds both prompts by their ids, and nothing is made twice.

The id goes last, when the picture is on your disk. As long as it is there the picture counts as `left`, even if there is a file with its name, since the program may have been killed while it wrote that. [Stop, retry, and never run twice](/guides/stop-and-retry) shows all that `Run` does with an id.

## Wait when ComfyUI is away

::Program{file="crash"}

Now ComfyUI itself crashes, and is started again. It has forgotten its queue, so `Run` fails with `PromptNotFound`. `isBack` waits until ComfyUI answers, and `retry` queues the same prompt once more, with the same id.

The same lines get you through a night without network. `Run` gives up after 30 seconds without an answer. It fails with a `ComfyRequestError` then, and `waitUntilReady` asks once a second for up to 12 hours. ComfyUI makes what is in its queue meanwhile, and the next try only fetches it. If your network is often down, raise `concurrency`, so that more is in the queue by then.

After five more tries the program leaves a picture for the next start. So one that crashes ComfyUI each time doesn't keep the others from being made.

ComfyUI has to come back by itself. Run it as a service that starts it again, or in a container with `--restart always`.

## Look at it in the morning

The last line says how it went: `4 made, 1 failed, 0 left`. The folder `pictures` says it for each:

| There is                          | It is  | The next start                        |
| --------------------------------- | ------ | ------------------------------------- |
| `storm.png`                       | made   | leaves it out                         |
| `planet.txt`, which says why      | failed | leaves it out, unless you delete that |
| `sail.id`, whatever else is there | left   | fetches it, or makes it               |
| nothing                           | left   | makes it                              |

If something is left, start the program again. You can do that at any time, but only once at a time.

Start it on a computer that stays awake, best on the one that has ComfyUI. When a laptop sleeps, the program does too. On a Mac, `caffeinate -i node night.ts` keeps it awake until the program ends.

## A folder of photos

Your list can also be a folder. Then the names are those of the photos, and each photo is sent to ComfyUI before its run:

```ts
import { Array, Effect, FileSystem } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
// ---cut---
const isPhoto = /\.(png|jpe?g|webp)$/i

const names = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const files = yield* fs.readDirectory("photos")
  return Array.filter(files, (file) => isPhoto.test(file))
})

/** The photo's path in ComfyUI, for a `LoadImage` node. */
const send = Effect.fn(function* (name: string) {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const photo = yield* comfy("UploadImage", {
    image: yield* fs.readFile(`photos/${name}`),
    filename: name
  })
  return ComfySchema.filePath(photo)
})
```

In `night.ts`, go through `names` in place of the jobs, and let `paint` give `workflowOf` what `send` gives it. `store.ts` stays as it is. [Images, video and other files](/guides/images-and-files) has a workflow that paints a picture over.

## More than one GPU

A pool of ComfyUIs takes the place of the one in `comfy.ts`, and `concurrency` becomes twice as many as there are servers. [Use several GPUs as one](/guides/several-gpus) shows it.

One thing is different. When your program starts again, the pool doesn't know which server had a picture that is done by then, and another one may make it once more. [It can keep that on disk](/guides/several-gpus#never-make-one-twice).

## What happens when

| What happens                                   | To the picture                                  |
| ---------------------------------------------- | ----------------------------------------------- |
| You press Ctrl+C                               | ComfyUI stops it, and the next start makes it   |
| The program is killed before it queues it      | The next start makes it                         |
| The program is killed after that               | ComfyUI makes it, and the next start fetches it |
| The program is killed while it writes the file | The next start fetches it again                 |
| The network is away                            | ComfyUI makes it if it is in the queue          |
| ComfyUI crashes before it is made              | It is queued again                              |
| ComfyUI crashes before you have it             | It is made again, since ComfyUI forgot it       |
| Somebody takes it out of ComfyUI's queue       | It is queued again                              |
| Somebody stops it in the editor                | It is left for the next start                   |
| Your disk is full                              | The program ends. Make room, and start it again |

## What can go wrong

- **You changed a text, and the old picture stays.** The program goes by the name. Give the picture a new name, or delete all its files in `pictures`. When you change `workflow.ts`, begin with an empty folder.
- **A picture is made twice.** Two copies of the program ran at once. Each looks for an id before it makes one, but at the same moment both find none.
- **Everything is left at once.** ComfyUI answers, but not to you: the password or the API key in `comfy.ts` is wrong. The line of each picture says so.
- **One picture is left each time.** Its line says why. With status 404, somebody deleted the file on ComfyUI's side. Delete the `.id`, and the picture is made anew.
- **All of them failed for one reason.** A model is missing, or a node. Put that right, and delete the notes with `rm pictures/*.txt`.
