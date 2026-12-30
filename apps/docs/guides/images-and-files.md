---
title: Images, video and other files
summary: Give a workflow pictures of yours, and get out what it made, however large that is.
search: upload, download
section: Runs you can rely on
next: when-a-run-fails, make-many-pictures
---

::Result{file="stream"}

ComfyUI works with files of its own: what you give it lies in its `input` folder, and what it makes in `output`. Your program puts a file into one and takes files out of the other.

`workflow.ts` paints a picture over. It loads the picture by its name on the server, which it gets as `image`. Its `nodes.ts`, and `comfy.ts`, are those of [Get started](/guides/get-started), and `sketch.png` can be any picture of yours.

## Give it a picture

::Program{file="upload"}

`UploadImage` sends the bytes of one picture and tells you where they are now. That is not always the name you gave: if another file has it, ComfyUI calls yours `sketch (1).png`. `ComfySchema.filePath` writes the place as `LoadImage` wants it.

What a run gives you are places too, not pictures. A `type` of `output` is a file that `SaveImage` keeps. `temp` is one that `PreviewImage` shows, and that is gone when ComfyUI starts again.

## Get out what it made

::Program{file="stream"}

`GetImageStream` hands you a file in small pieces as they arrive, and `fs.sink` writes each of them down. So a video of two gigabytes needs no two gigabytes of memory. For a picture that you want to hold in your hand there is `GetImage`, which gives you all of its bytes.

`imagesOf` finds pictures, and the videos that some nodes list among them. `filesOf` finds every kind of file: a sound and a 3D model too. With a `nodeId` you get only what that node made.

## Send a picture only once

::Program{file="once"}

An app that edits the same photo again and again would send it each time. `ComfyUploads` names a file by what is in it, and sends it if ComfyUI doesn't have it yet.

Now and then somebody cleans the `input` folder. `retryStale` notices that ComfyUI misses a file that was there before, and runs the whole step once more, with the upload.

## Look at a picture without loading it

::Program{file="size"}

`ImageInfo` reads the format and the size from the first bytes. Then it stops, and the rest is never sent. It knows PNG, JPEG, WebP and GIF.

What a PNG knows about how it was made, `PngMetadata` reads. [Run a workflow you saved](/guides/run-a-saved-workflow#start-from-a-picture) has an example.

## Send a large file

`UploadImage` holds all the bytes, which is fine for a picture. `UploadStream.direct` sends a file while it reads it. For that it needs the connection itself:

```ts
import { NodeSocket } from "@effect/platform-node"
import { Effect, FileSystem, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyConnection, UploadStream } from "effect-comfy"
// ---cut---
const Connection = ComfyConnection.layer({
  baseUrl: new URL("http://127.0.0.1:8188")
}).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))
const Comfy = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(Connection))

const upload = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  return yield* UploadStream.direct({
    image: fs.stream("clip.mp4"),
    filename: "clip.mp4"
  })
})
```

ComfyUI takes files of up to 100 MiB, unless it was started with another `--max-upload-size`. `GetFeatures` tells you as `max_upload_size` what it takes.

## What can go wrong

- **Invalid image file.** The workflow loads a file that isn't in ComfyUI's `input` folder. The run fails with a `PromptValidationError`, and `ComfyError.missingInputFiles` names the files.
- **Status 413.** The file is larger than ComfyUI takes.
- **Status 404 from `GetImage`.** The file isn't there any more: someone deleted it, or it was a `temp` file and ComfyUI has started again since.
- **Fewer files than you expected.** ComfyUI doesn't run a node again when nothing about it changed, but you still get what it made then. Only nodes that save or show something are in the outputs.
