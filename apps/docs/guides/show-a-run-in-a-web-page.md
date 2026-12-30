---
title: Show a run in a web page
summary: A button on your site that has ComfyUI paint, and a bar that says how far it is.
search: web page, browser, website, frontend, Next.js, SvelteKit, Hono, React, server-sent events, SSE, progress bar
messages: blocked by CORS policy, no Access-Control-Allow-Origin header is present on the requested resource
section: When others depend on it
next: share-one-comfyui, stop-and-retry
---

::Result{file="stop"}

Someone types a few words on your site, presses a button and watches their picture come. Try it on the page here. No model paints there: a fake ComfyUI answers, with pictures that are ready.

Your site needs two things for that: a page, and a route on your server that the page asks. The route has ComfyUI do the work. The page never talks to ComfyUI itself: the browser would block that (CORS), and a visitor doesn't learn where ComfyUI is.

You can go from an empty folder to this page here. If you have a site already, made with Next.js, SvelteKit, Hono or anything else that answers a `Request` with a `Response`, the same files fit in there, and [See it in your browser](#see-it-in-your-browser) says where.

You need what [Get started](/guides/get-started#install-it) installs, and a workflow that you saved in ComfyUI. Here it is `postcards/autumn.json`, and its text is called `Positive.text`. [Run a workflow you saved](/guides/run-a-saved-workflow) shows how to find the names in yours.

## Answer with the picture

::Program{file="answer"}

`POST` takes the request of a visitor and gives back the answer. It reads their words, runs the workflow with them, and sends the picture once it is there.

`comfy.ts`, beside it, isn't the one from the other guides. Those programs run once and end. A server goes on, and connects to ComfyUI once for all requests: `ManagedRuntime` does that with the first one. Its `runPromise` runs an Effect in a function that has to give a promise.

`request.signal` says when the visitor has gone. `runPromise` then stops the run too, so ComfyUI doesn't paint for nobody.

## Ask for it from the page

::Program{file="wait"}

This is the script of the page. A press on the button sends the words to the route. What comes back are the bytes of a picture, and `URL.createObjectURL` makes an address of them for the `<img>`.

The page itself is under the code. Press Paint there too: the picture comes, but nothing says how long it takes.

## See it in your browser

```sh beside
$$ cp $SITE/samples/site/index.html .
$$ grep -v oxlint $SITE/samples/site/server.ts > server.ts
$< index.html
$< server.ts
$? npm install --save-dev esbuild
$? npx esbuild page.ts --bundle --outfile=page.js
$? node server.ts
```

Put `index.html` and `server.ts` in the folder where `comfy.ts`, `route.ts` and `page.ts` are. Then run the three commands and open `http://localhost:3000`. It looks plainer than the page here, since it has no styles yet. If the picture is broken, the terminal with your server says why, and most often ComfyUI isn't running.

A browser can't run TypeScript, so esbuild makes `page.js` out of `page.ts`. Whenever you change a file, run the last two commands again.

With a framework you need neither `index.html` nor `server.ts`. Put `route.ts` where it looks for such functions:

| Framework | File                                | What to change                                                                                             |
| --------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Next.js   | `app/api/picture/route.ts`          | Nothing                                                                                                    |
| SvelteKit | `src/routes/api/picture/+server.ts` | They get `({ request })` in place of `(request)`                                                           |
| Hono      | Beside the one with your routes     | There, add `app.post("/api/picture", (c) => POST(c.req.raw))`, and later the same with `app.get` and `GET` |

`comfy.ts` goes beside that file. In a component of React or Svelte, do in the button's handler what `page.ts` does in its own, and set your state where it sets its elements.

## Say how far it is

::Program{file="route"}

The first version keeps the visitor waiting, and nobody knows how long. Now the answer begins at once, and goes on for as long as the run does. The page can't read that yet. So before you try it, take the new `page.ts` too, and `states.ts`. The next step is about them.

`PromptState.fold` makes states of what happens: `Queued`, then `Running` each time that something is new, and at the end `Succeeded`, `Failed` or `Interrupted`. With `withWorkflow` they know the workflow, and so how much of it is done. `RunSse.fromStates` sends each one as it comes, as a server-sent event.

The states are text, and have no picture in them. So the page asks for that with a second request. `GET` finds the run by its id in ComfyUI's history, and sends what it made.

If ComfyUI can't be reached, or refuses the workflow, the page only hears that it didn't work. `Stream.tapError` writes the reason to your own log, and `Stream.mapError` keeps it from the browser: it can have the names of all your models in it.

## Move the bar

::Program{file="page"}

`statesOf`, in `states.ts`, reads the events one after the other, until the run is over. Each has a `_tag`, and TypeScript knows what else is there: `overallProgress` goes from 0 to 1 while it is `Running`, and `activeNode` is the node that is at work, with the title that it has in the editor.

The page needs nothing from effect-comfy but the type, which is gone once esbuild is done. So `page.js` stays at about 2 kB. If your page has Effect anyway, `Sse.decode` and the schemas `PromptState.PromptState` and `RunSse.RunError` read the same events, and check them.

Don't use the browser's `EventSource` for this. It asks again whenever an answer ends, and each time that would be another picture.

## Stop when nobody waits

::Program{file="stop"}

A visitor who closes the page ends the request, and with it the run: ComfyUI stops in the middle of it, or never starts if it was still waiting. You have that already, since the route has the `signal`. Only [Vercel wants to be asked for it](#what-can-go-wrong).

The Stop button ends the request in the same way, with an `AbortController`. The timeline shows it: the first run breaks off, and the second one gets to its end.

While a picture is on its way, Paint is off. Otherwise each impatient press is one more in the queue.

## Before strangers use it

```ts beside
import { Layer, ManagedRuntime } from "effect"
import { ComfyClient } from "effect-comfy"
declare const Comfy: Layer.Layer<ComfyClient.ComfyClient>
// ---cut---
// In comfy.ts, in place of the old runtime
import { RateLimiter } from "effect/persistence"

const Store = RateLimiter.layerStoreMemory
const Limits = RateLimiter.layer.pipe(Layer.provide(Store))
export const runtime = ManagedRuntime.make(Layer.merge(Comfy, Limits))
```

```ts beside
import { Effect } from "effect"
// ---cut---
// In route.ts
import { RateLimiter } from "effect/persistence"

const refusal = Effect.fn(function* (request: Request) {
  const bytes = request.headers.get("content-length")
  const isShort = bytes !== null && Number(bytes) <= 1000
  if (!isShort) {
    return new Response("Fewer words, please", { status: 413 })
  }
  const limiter = yield* RateLimiter.RateLimiter
  const isWithin = yield* Effect.isSuccess(
    limiter.consume({
      key: request.headers.get("x-forwarded-for") ?? "someone",
      limit: 5,
      window: "1 hour",
      onExceeded: "fail"
    })
  )
  if (!isWithin) {
    return new Response("That was all for this hour", { status: 429 })
  }
})

// In POST, before it reads the text:
//   const refused = yield* refusal(request)
//   if (refused) return refused
```

Their words get into the workflow only where `params` names an input, and there they are nothing but words. Never let a page send a workflow, or the name of an input: a workflow can do whatever ComfyUI can. `refusal` looks at the length before `POST` reads anything, so nobody can fill the memory of your server.

There is one GPU and one queue. Whoever asks a hundred times keeps all others waiting, so it also gives each visitor only five pictures an hour. It knows them by the address that a proxy before your server writes into `x-forwarded-for`. Without a proxy they all count as one. And the proxy has to write that header anew, or a visitor can put there what they like. Where people log in, take their name instead. The limiter counts in the memory of one server, and `RateLimiter.layerStoreRedis` counts for several.

Nobody guesses the address of a picture, since the id in it is random. But whoever has the address sees the picture. If pictures are private, write down whose id it is when you see `Queued`, and look there first in `GET`.

ComfyUI writes the whole workflow into each PNG, with the words. `comfy("GetImage", { ...image, channel: "rgb" })` gets one without it, and without transparency.

The states tell the page the titles of your nodes, the names of the files, and what a node says when it fails. If ComfyUI refuses a part of your workflow, they say why, and that can name your models. They don't have the address of ComfyUI, nor the token of a [host](/guides/share-one-comfyui).

## What can go wrong

- **The bar stays empty, and then all is there at once.** Something between your server and the browser holds the answer back until it is complete. `RunSse` asks proxies not to do that, with `x-accel-buffering: no` and `no-transform`. Turn off buffering and compression for this route where it happens anyway.
- **The picture could not be made.** Your server's log has the reason. Most often ComfyUI isn't running, or `baseUrl` is wrong. [When a run fails](/guides/when-a-run-fails) has the others.
- **The answer ends too soon.** Hosting services stop a function after some time, and a run can take longer. In Next.js, `export const maxDuration = 300` in `route.ts` asks for five minutes. A server that is somewhere else also can't reach a ComfyUI at `127.0.0.1`: it needs [a host](/guides/share-one-comfyui).
- **ComfyUI paints on after the visitor has left.** Vercel tells a function of that only if you ask for it, in `vercel.json`: `{ "functions": { "app/api/**/route.ts": { "supportsCancellation": true } } }`.
- **An old picture is gone.** ComfyUI forgets its history when it restarts, and then `GET` finds nothing by the id. Keep pictures that have to last where your site keeps its other files.
- **SvelteKit answers with status 403.** With `adapter-node` it has to know the address of your site, or it takes the page's request for one from somewhere else. Start it with `ORIGIN=https://example.com node build`.
- **`next build` doesn't like the imports.** Set `allowImportingTsExtensions` in `tsconfig.json`, or leave out the `.ts`.
