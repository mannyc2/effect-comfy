import { Option, Record, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { GetAgent, GetCuts, GetKinds, GetPool, GetProgram, GetRecipe, GetSamples } from "../data/queries.ts"
import { Follow } from "../home/Follow.ts"
import { Hero } from "../home/Hero.ts"
import { near } from "../home/near.ts"
import { Part } from "../home/Part.ts"
import { Start } from "../home/Start.ts"

const Agent = Component.lazy(
  "Agent",
  near("agent", () => import("../lab/agent/Agent.ts").then((module) => module.Agent))
)
const Cuts = Component.lazy(
  "Cuts",
  near("tests", () => import("../lab/cuts/Cuts.ts").then((module) => module.Cuts))
)
const Pool = Component.lazy(
  "Pool",
  near("pool", () => import("../lab/pool/Pool.ts").then((module) => module.Pool))
)

export const HomeNoDeps = Html.component({
  name: "Home",
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    page: { query: GetRecipe, args: () => ({ id: "galaxy-in-a-bottle" }) },
    follow: { query: GetProgram, args: () => ({ id: "follow" }) },
    agent: { query: GetAgent, args: () => ({}) },
    pool: { query: GetPool, args: () => ({}) },
    cuts: { query: GetCuts, args: () => ({}) },
    samples: { query: GetSamples, args: () => ({}) },
    kinds: { query: GetKinds, args: () => ({}) }
  }
}).make({
  init: () => null,
  update: ($) => $.model,
  head: () => [
    Head.title("ComfyUI workflows in TypeScript"),
    HtmlHead.meta({
      name: "description",
      content:
        "A typed TypeScript client for ComfyUI: write workflows, run them, and follow them to the images they make."
    })
  ],
  view: (h) =>
    h.div.class("home").children(
      AsyncResult.match(h.queries.page, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) => Hero(h, { key: "hero", props: value })
      }),
      AsyncResult.match(AsyncResult.all({ drawn: h.queries.agent, samples: h.queries.samples }), {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value: { drawn, samples } }) =>
          Option.match(Record.get(samples, "tool"), {
            onNone: () => null,
            onSome: (code) =>
              Part(h, {
                id: "agent",
                title: "Let an agent run your workflow",
                words:
                  "An agent can make pictures with your workflow, changing only the inputs you allow. You serve it as an MCP tool, and the picture comes back in the answer.",
                figure: Agent(h, { key: "agent", props: { drawn, code } })
              })
          })
      }),
      AsyncResult.match(h.queries.follow, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) =>
          Part(h, {
            id: "follow",
            title: "See what a run is doing",
            words:
              "Show people their place in the queue, the node at work, each step and the finished files. Each update is a typed event your code can respond to.",
            isBeside: true,
            figure: Follow(h, { key: "follow", props: value })
          })
      }),
      AsyncResult.match(AsyncResult.all({ runs: h.queries.pool, samples: h.queries.samples }), {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value: { runs, samples } }) =>
          Option.match(Option.all({ load: Record.get(samples, "pool"), model: Record.get(samples, "pool-by-model") }), {
            onNone: () => null,
            onSome: (codes) =>
              Part(h, {
                id: "pool",
                title: "Run on several servers",
                words:
                  "Use several ComfyUI servers without rewriting your program. You choose where each prompt goes, and a server that stops answering gets no new ones until it returns.",
                isOnCanvas: true,
                figure: Pool(h, { key: "pool", props: { runs, codes } })
              })
          })
      }),
      AsyncResult.match(h.queries.cuts, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) =>
          Part(h, {
            id: "tests",
            title: "Test without a GPU",
            words:
              "Test your code with the fake ComfyUI that comes with the library, with no server or GPU. A test clock skips the waiting, so slow runs finish fast.",
            figure: Cuts(h, { key: "cuts", props: { drawn: value } })
          })
      }),
      AsyncResult.match(h.queries.kinds, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) => Start(h, value)
      })
    )
})

export const Home = HomeNoDeps.pipe(
  Component.provide([
    GetRecipe.layer,
    GetProgram.layer,
    GetAgent.layer,
    GetPool.layer,
    GetCuts.layer,
    GetSamples.layer,
    GetKinds.layer
  ])
)
