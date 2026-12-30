---
title: Give an agent a workflow
summary: Let Claude Code or an agent of your own make pictures with your workflow, and decide what it may change.
search: mcp, claude desktop, llm, tools, function calling, ai
section: When others depend on it
next: run-a-saved-workflow, stop-and-retry
---

::Result{file="agent"}

An agent can call your workflow as a tool: it says what should be on the postcard, and gets the picture. You need this when a model decides what to paint, in Claude Code or in a program of yours. Then you also want to say what it may change, how long it may take, and what it hears when something goes wrong.

Agents find their tools on an MCP server. Yours is a small program, `postcards.ts`. No model runs on this page: `agent.ts` stands in for the agent. It talks to the server as one does, but what it wishes for is written by hand.

`Comfy` comes from `comfy.ts`, which says where your ComfyUI is. [Get started](/guides/get-started#keep-the-address-in-one-place) makes that file. Put the files of this page next to it.

## Make the workflow a tool

::Program{file="open"}

`TemplateTools.layer` makes a tool of each workflow in its list. Put one that you saved in ComfyUI in place of `postcards/autumn.json`.

`McpServer.layerStdio` serves the tools over standard input and output: the agent starts `node postcards.ts` itself, and talks to it there. So your program can't print anything of its own, and its logs go to stderr.

Run `node look.ts`. It starts the server and asks what the tool takes. If it says `Invalid MCP JSON`, the server couldn't start: `node postcards.ts` tells you why, and most often ComfyUI isn't running.

The tool takes every input you could set, because nothing says which ones it should be. An agent could ask for 4096 pictures at once, or for another model.

## Choose what it may set

::Program{file="named"}

`params` names the inputs that the agent gets. The others keep the value that you saved, and the tool doesn't mention them. Only a seed is new for each call. Mind that an empty `params` is the same as none: it gives every input away.

`input` is the title of the node and the name of its input, as ComfyUI's editor shows them. Write a space where there is one, as in `Load Checkpoint.ckpt_name`. `look.ts` had a `_` in its place, because an agent's tools can't have spaces in these names.

A model knows your tool only from its descriptions. Say what comes out and how long it takes, and for each input what to write there. The ten seconds here are made up, so put in what yours takes.

The agent gets back how the run ended, and up to four of the pictures it saved, each of 8 MiB at most. ComfyUI writes the whole workflow into each PNG, so an agent can still read there what you didn't name. To keep that from it, [write the tool yourself](#write-the-tool-yourself).

The workflow is read again for each run, so what you change in the editor is in the next picture. The inputs stay as they were when the server started.

## Add it to Claude Code

```sh beside
$? claude mcp add postcards -- node ~/postcards/postcards.ts
$? claude mcp get postcards
```

What comes after `--` is the command that starts your server, here from a folder `postcards` in your home folder. Give the whole path, so that it works from everywhere, and on Windows without `~`. ComfyUI has to be running, because the server reads your workflow when it starts. `claude mcp get` says whether it could connect. If it couldn't, run `node ~/postcards/postcards.ts` yourself: it prints the reason. Then start `claude` and ask for a postcard.

So it is there for you alone, and in this one project. With `--scope user` before the name you have it in all of them. For everyone who has the project, put the files into it, and this into its `.mcp.json`:

```json
{
  "mcpServers": {
    "postcards": {
      "command": "node",
      "args": ["${CLAUDE_PROJECT_DIR:-.}/postcards.ts"]
    }
  }
}
```

Claude Desktop reads the same `mcpServers`, with the whole path in `args`. In the permissions of Claude Code the tool is called `mcp__postcards__postcard`.

## Write the tool yourself

::Program{file="own"}

`params` can give an input a name, but not a limit: a width goes as far as the node allows. For limits, for choices, or to add words of your own, write the tool as a function.

`parameters` is all that an agent can send. What doesn't fit is refused before your function runs. Here the text can't be longer than 300 characters, the sizes have names, and the style is always yours. The three names under `params` are from `postcards/autumn.json` again, so put those of your workflow there.

`content` makes the answer, and here that is the pictures alone. `mimeType` has to be what your workflow saves. The workflow is still in each PNG, with your style too. To leave it out, have ComfyUI write the picture anew, with `comfy("GetImage", { ...image, channel: "rgb" })`.

An agent that you write with Effect needs no server for this. `LanguageModel.generateText` takes `tools` as its `toolkit`, and `toModelOutput` on the tool shows the pictures to the model.

## One picture at a time

::Program{file="limited"}

An agent can call a tool many times at once, and then its prompts are in the queue before those of everybody else. `easel` lets one through, and the others wait in the server. So there is never more than one prompt from it in ComfyUI.

The time limit counts the wait too. When it is over the run stops in ComfyUI, as it does when the agent takes its call back. Ten seconds are for this page. Give your workflow a few minutes.

`agent.ts` now asks for four postcards at once. One has a shape that doesn't exist, so it never gets to ComfyUI. On this page the last one waits too long.

An agent goes by what an error says, so say what to do next. It reads the message of an error that `failure` names. Any other error goes to your log, and the agent only hears that there was one.

## One server for several agents

::Program{file="http"}

So far each agent starts a server of its own, and each server has its own easel. Over HTTP all agents talk to one, and so they share the limit. `tool.ts` has the tool from before, with the ten seconds of this page again, so put your minutes there too. Only the way in is new.

`McpServer.layerHttp` lets everyone in who can reach the port. `Door` asks them for a token first. That is a password you make up: `node -p "crypto.randomUUID()"` prints a good one. Set `POSTCARDS_TOKEN` to it before you start `node server.ts`, and again where the agent runs, be it `agent.ts` or Claude Code. If it isn't set, the server stops with `Expected string at ["POSTCARDS_TOKEN"]`. The address goes into `.mcp.json`:

```json
{
  "mcpServers": {
    "postcards": {
      "type": "http",
      "url": "http://studio:3000/mcp",
      "headers": { "Authorization": "Bearer ${POSTCARDS_TOKEN}" },
      "timeout": 300000
    }
  }
}
```

If you added `postcards` with `claude mcp add` before, take that one out with `claude mcp remove postcards --scope local`. Claude Code would go on with it, and never ask the one in `.mcp.json`.

`studio` is the machine that the server runs on, here and in `agent.ts`. If that is your own, write `localhost`. The `timeout` is in milliseconds. Without it Claude Code waits 60 seconds for an answer to begin, and this server answers when the picture is done.

Nothing on this way is encrypted: whoever can listen in on the network reads the token, the texts and the pictures. That is fine in a network that you trust, or in a VPN. Anywhere else, put a proxy with a certificate in front, as in [Before you let others in](/guides/share-one-comfyui#before-you-let-others-in).

## Give it all of ComfyUI

```sh beside
$? npm install --global effect-comfy-cli
$? claude mcp add comfy -- comfy mcp
```

`comfy mcp` needs no program of yours. It makes a tool of nearly every call that ComfyUI has, more than 40 of them. That is good for an agent that helps you build workflows on your own machine: it looks up nodes, runs what it wrote, and reads the errors.

It is a bad idea where others work too. `ClearQueue`, `ClearHistory` and `DeleteWorkflow` are among the tools, and nothing brings back what they take away. With `comfy mcp --readonly` the agent changes nothing, but it still reads everyone's prompts, pictures and workflows.

`comfy mcp postcard.json` adds a tool for that workflow to the others. It doesn't replace them. `postcard.template.json` next to it has its description and `params`. For the workflow alone, use the server from above.

To give an agent a few calls, name them in a server of your own, in place of `TemplateTools.layer`:

```ts
import { Effect } from "effect"
import { ComfyClient, ComfyRpcs } from "effect-comfy"
import { RpcMcp } from "effect-comfy/mcp"

const Tools = RpcMcp.layer(ComfyRpcs.ComfyRpcs, {
  client: Effect.service(ComfyClient.ComfyClient),
  expose: ["GetQueue", "ListModels"]
})
```

## Which one to take

| The agent should                             | Give it                             |
| -------------------------------------------- | ----------------------------------- |
| Make one kind of picture, in its own words   | `TemplateTools.layer` with `params` |
| Keep to your limits, or get the picture only | A tool that you write               |
| Do a few things in ComfyUI                   | `RpcMcp.layer` with `expose`        |
| Look around, on a ComfyUI that is yours      | `comfy mcp --readonly`              |
| Build workflows with you                     | `comfy mcp`                         |

## What can go wrong

- **Claude Code can't connect, or `look.ts` says "Invalid MCP JSON".** The server stopped as it started. Run `node postcards.ts` in a terminal, and it says why. If it prints nothing and waits, it is fine: stop it with Ctrl+C. `TemplateTools.layer` reads the workflow when the server starts, so ComfyUI has to run by then, and each name in `params` has to fit. A tool that you wrote asks ComfyUI only once an agent calls it.
- **"Tool execution failed due to an internal server error."** The agent hears this for an error that `failure` doesn't name. What it was is in the log.
- **It paints all night.** One at a time is still hundreds by the morning. Count the calls in your function, and fail with a message that says it is enough.
- **The picture doesn't arrive.** Claude Code takes no more than 16 MiB in one answer over HTTP, and a picture grows by a third on the way. Send fewer, or smaller ones.
