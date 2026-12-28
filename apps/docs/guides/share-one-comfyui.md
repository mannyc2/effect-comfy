---
title: Share one ComfyUI
summary: Let a team or an app use one GPU, through a small server that asks for a token.
section: When others depend on it
next: several-gpus, show-a-run-in-a-web-page, stop-and-retry
---

::Result{file="paint"}

ComfyUI has no login. Whoever reaches its port can run anything on it, stop your runs and delete your workflows. So it listens only to its own machine, and it is best to leave it that way.

A host is a small server beside it. It asks each caller for a token, and passes the calls on to ComfyUI. Your programs stay as they are, except for the lines that say where ComfyUI is.

You need one when several people, or an app on another machine, use the same GPU. If you are the only one, an SSH tunnel to ComfyUI's port will do. The host is for programs: it doesn't show ComfyUI's editor.

## Start a host

```sh beside
$? npm install --global effect-comfy-cli
$? export COMFY_HOST_TOKEN=$(openssl rand -base64 32)
$ comfy serve &
$ COMFY_HOST_URL=ws://127.0.0.1:8189/rpc comfy list-models --folder checkpoints
```

Do this on the machine with the GPU, where ComfyUI runs. The token is a password that you make up, and all who may use the host get the same one. Without it `comfy serve` doesn't start.

The last command is for another terminal, with the same `COMFY_HOST_TOKEN`. `COMFY_HOST_URL` sends any `comfy` command through the host, `comfy run` too. So a colleague needs no program to use your GPU.

So far the host listens only to its own machine as well. With `comfy serve --listen 0.0.0.0` others can connect. Read [Before you let others in](#before-you-let-others-in) first, since the token then goes over the network for anyone there to read.

## Call it from your program

::Program{file="paint"}

`ComfyClient.layerRemote` takes the place of `ComfyClient.layer`. It has the address of the host, here on a machine called `studio`, and the token. That is all that changes: `paint.ts` would run against a ComfyUI of its own as it is.

`Config.Redacted` reads the token from the environment, so it isn't in your code, and it prints as `<redacted>` if it ends up in a log.

Files go through the host too. `UploadImage` sends one there and `GetImage` gets one back, so nobody needs access to ComfyUI's folders.

This page can't run `comfy serve`. In its place there is `host.ts`, which you write [further down](#write-the-host-yourself).

## See who waits for whom

::Program{file="turns"}

There is one queue, and ComfyUI runs one prompt at a time. Whoever comes first is first, whichever program or person it is.

Mia wants two pictures, and asks for the second when the first is there. So Noah, who comes a second later, waits for one picture and not for two. Had Mia queued both at once, Noah would be last. That is worth a rule in a team: queue the next prompt when the last is done, not a hundred in one go.

`GetQueue` and `QueueStatus` list who waits, in order. The place of your prompt in `pending` is how many go before it, besides the one that runs. With `front: true` a run goes ahead of all who wait, and anybody may do that.

When one GPU isn't enough any more, `comfy serve` takes several ComfyUIs, each as `--backend name=url`, and gives a prompt to the one with the least to do. [Use several GPUs as one](/guides/several-gpus) has the rest.

## Be ready for a restart

::Program{file="again"}

Now the host is gone for a second, as when you start it again with a new version. A run through a host then fails at once, with a `ComfyRequestError`. That is different from a program that talks to ComfyUI itself, where `Run` waits and goes on. The client connects again, but only for the next call, so the retry is yours.

The prompt goes on meanwhile. You can see it below the code: `studio` is out of reach, and ComfyUI, at `:8188`, works on. The host leaves a prompt there if you can find it again, and with a `promptId` of your own you can. The next try finds it, and nothing runs twice. [Stop, retry, and never run twice](/guides/stop-and-retry) has more about that.

The queue and the history are ComfyUI's, and the host keeps neither. So a restart costs nobody their place. And when you stop your own program, its run stops, as it does without a host.

## Write the host yourself

::Program{file="host"}

`comfy serve` will do until you want something in the host that is yours: a limit, a page, a log. This is all it takes.

`ComfyHost.layer` adds the host's routes to a router, and `HttpRouter.serve` serves them. So you can also add them to a server that you already have. `ComfyConnection` is the host's own way to ComfyUI, and `Layer.launch` runs it all until you stop it.

`healthEndpoints` is for whatever watches over your servers. `/healthz` answers as long as the host runs. `/readyz` answers 200 if ComfyUI does too, and 503 if it doesn't. They ask for no token, and tell nothing about ComfyUI but that. With `comfy serve` you get them with `--health-endpoints`.

## Give everyone a share

::Program{file="limited"}

`rateLimit` says how much one may ask for. Here that is two runs, and after them one more every 30 seconds. `procedures` has the calls that count. Leave it out and all of them do, down to the one that gets a picture.

`key` says who is counted together. Without it, everyone shares one limit. Here it is the name in the header `x-user`, which `app.ts` sets for each of its users with `ComfyClient.withHeaders`. A program for one person gives it to `layerRemote` once, as `headers`.

The host believes what the header says. That is fine for an app that knows its users, and for colleagues. It stops nobody who takes another name.

A call too many fails with status 429. `isTransient` is true for that, so the retry from before works here too. What counts is how often someone asks: a long video is one run, as a small picture is.

## Show pictures in a browser

```ts beside
import { Config, Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { ComfyHost } from "effect-comfy"
const html = ""
// ---cut---
// In host.ts
const Host = Layer.unwrap(
  Effect.map(Config.Redacted("COMFY_HOST_TOKEN"), (token) =>
    Layer.merge(
      ComfyHost.layer({ token, sessionPath: "/session" }),
      HttpRouter.add("GET", "/", HttpServerResponse.html(html))
    )
  )
)
```

```ts beside
const token = ""
const picture = new Image()
const image = { filename: "shared_00001_.png" }
// ---cut---
// In the page, with the token that someone typed
await fetch("/session", {
  method: "POST",
  body: JSON.stringify({ token })
})
picture.src = `/images/${image.filename}`
```

If your app has a server of its own, that server is the one who calls the host. It gets a picture with `GetImage` and hands it on, and your users see neither the host nor the token. [Show a run in a web page](/guides/show-a-run-in-a-web-page) has the whole of it.

A page can also load pictures from the host itself. `/images` has every file that ComfyUI saved, by its name, with `?subfolder=` and `?type=` if it has them. `/previews` has the last preview of a run that was started with `previews`, by its prompt id. Both want the token, and an `<img>` can't send one.

So the browser logs in. `sessionPath` is where it sends the token once, and gets a cookie for it that no script can read. With `cookieAuth: true` the cookie opens `/rpc` as well, for a page that queues runs itself.

`html` is your page. It has to come from the host, as here, or from the same site and be listed in `allowedOrigins`, since a browser doesn't send the cookie from any other. Anyone can open it before they log in. `ComfyHost.layerRequireLogin` is for the pages that only those with the token may see.

## Before you let others in

```sh beside
$$ printf 'comfy.example.com {\n  reverse_proxy 127.0.0.1:8189\n}\n' > Caddyfile
$ cat Caddyfile
$? caddy run
```

The host speaks `ws://`, which isn't encrypted. Whoever can listen on the network can read the token. In a network that you trust, or in a VPN, `--listen 0.0.0.0` is fine. On the internet, put a proxy with a certificate before the host, and leave the host on `127.0.0.1`. With [Caddy](https://caddyserver.com) that is three lines, and your programs then use `wss://comfy.example.com/rpc`.

Start ComfyUI itself without `--listen`. Otherwise everyone can go round the host, and the token is worth nothing.

The token is one key to everything. There are no accounts and no roles:

- Anyone who reaches the host can ask `/healthz` and `/readyz`, and open pages of yours, if you have them.
- Anyone with the token can make every call there is: run any workflow, see everybody's prompts and pictures, stop their runs, and delete workflows.
- Anyone on the GPU's machine can do the same without a token, at ComfyUI's own port.

So give it to those whom you would let use the machine. For all others write an app that has the token, and that decides what they may do. To lock someone out, start the host with another token, and give that to the rest.

## What can go wrong

- **The ComfyUI host refused the token.** `COMFY_HOST_TOKEN` isn't the same on both sides. Your program hears of that only with the `FetchHttpClient.layer` in `comfy.ts`. Without it, a wrong token looks like a host that is down, since a WebSocket doesn't say why it didn't open.
- **ComfyUI could not be reached.** Either the host doesn't answer or ComfyUI doesn't answer the host. `/healthz` and `/readyz` tell you which.
- **Status 413.** The file is too large for one message. `comfy serve` takes 32 MiB, which is a file of about 24 MiB, unless `--max-payload` says otherwise.
- **The proxy doesn't pass WebSockets on.** Give `ComfyHost.layer` the `protocol` `"http"`, and use `ComfyClient.layerRemoteHttp`. Then a run goes on when you stop your program, so stop it with `Interrupt`.
- **`UploadStream.direct` doesn't compile.** It needs a `ComfyConnection`, which only a program has that talks to ComfyUI itself. `UploadStream.buffered` goes through the host.
- **An error says less than it did.** The host leaves out tracebacks and what ComfyUI answered word for word, since they can name files and addresses on its machine. ComfyUI's own log has them.
- **The browser shows an old picture.** It keeps what `/images` gives it for a year. When someone empties ComfyUI's `output` folder, the numbers begin at 1 again, and a new picture gets an old name. Give each run a `filename_prefix` of its own.
