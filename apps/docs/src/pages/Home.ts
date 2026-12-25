import { Option, Record, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import {
  GetAgent,
  GetCuts,
  GetKinds,
  GetLine,
  GetLinks,
  GetPool,
  GetPoster,
  GetProgram,
  GetRecipe,
  GetSamples
} from "../data/queries.ts"
import { Hero } from "../home/Hero.ts"
import { near } from "../home/near.ts"
import { Part } from "../home/Part.ts"
import { Start } from "../home/Start.ts"
import { Program } from "../program/Program.ts"
import { Sample } from "../ui/Sample.ts"

const Agent = Component.lazy(
  "Agent",
  near("agent", () => import("../lab/agent/Agent.ts").then((module) => module.Agent))
)
const Cuts = Component.lazy(
  "Cuts",
  near("tests", () => import("../lab/cuts/Cuts.ts").then((module) => module.Cuts))
)
const Line = Component.lazy(
  "Line",
  near("lost", () => import("../lab/line/Line.ts").then((module) => module.Line))
)
const LinkBoard = Component.lazy(
  "LinkBoard",
  near("links", () => import("../lab/links/LinkBoard.ts").then((module) => module.LinkBoard))
)
const Pool = Component.lazy(
  "Pool",
  near("pool", () => import("../lab/pool/Pool.ts").then((module) => module.Pool))
)
const Poster = Component.lazy(
  "Poster",
  near("drawings", () => import("../lab/poster/Poster.ts").then((module) => module.Poster))
)

export const HomeNoDeps = Html.component({
  name: "Home",
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    page: { query: GetRecipe, args: () => ({ id: "galaxy-in-a-bottle" }) },
    follow: { query: GetProgram, args: () => ({ id: "follow" }) },
    links: { query: GetLinks, args: () => ({}) },
    line: { query: GetLine, args: () => ({}) },
    agent: { query: GetAgent, args: () => ({}) },
    pool: { query: GetPool, args: () => ({}) },
    cuts: { query: GetCuts, args: () => ({}) },
    poster: { query: GetPoster, args: () => ({}) },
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
      AsyncResult.match(h.queries.follow, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) =>
          Part(h, {
            id: "follow",
            title: "Hear everything a run does",
            words:
              "A run is a stream of typed events: where it is in the queue, the node that works, each step, the files it made. Match on them, and the compiler tells you which one you forgot.",
            figure: Program(h, { key: "follow", props: value })
          })
      }),
      AsyncResult.match(h.queries.links, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) =>
          Part(h, {
            id: "links",
            title: "A wrong link doesn’t compile",
            words:
              "In JSON a link is two numbers, and a wrong one fails only when ComfyUI gets it. Here it is a name with a type. Drag a wire to another socket, or pick another name in the code.",
            figure: LinkBoard(h, { key: "links", props: value })
          })
      }),
      AsyncResult.match(AsyncResult.all({ line: h.queries.line, samples: h.queries.samples }), {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value: { line, samples } }) =>
          Part(h, {
            id: "lost",
            title: "It survives a lost connection",
            words:
              "Give the prompt an id of your own, and ask again with the same id for as long as it takes. ComfyUI goes on without you. When your program is back, it finds the prompt where it is by then.",
            code: Option.getOrUndefined(
              Option.map(Record.get(samples, "again"), (code) => Sample(h, { key: "again", props: { code } }))
            ),
            isBeside: true,
            figure: Line(h, { key: "line", props: line })
          })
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
                title: "Give a workflow to an agent",
                words:
                  "Serve it as an MCP tool, and pick what an agent may set. It hears of those inputs and nothing else, and the picture comes back in the answer.",
                figure: Agent(h, { key: "agent", props: { drawn, code } })
              })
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
                title: "More servers, same code",
                words:
                  "Give it all your servers in place of one, and say how to choose. One that stops answering gets no new prompts until it is back.",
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
            title: "All of this ran without ComfyUI",
            words:
              "Every run on this page went to a pretend ComfyUI that comes with the library. It queues, loads, steps, saves and fails as the real one does. Your tests can have it too, with a clock that skips the wait, so one test can cut off a run at every moment of it.",
            figure: Cuts(h, { key: "cuts", props: { drawn: value } })
          })
      }),
      AsyncResult.match(h.queries.poster, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) =>
          Part(h, {
            id: "drawings",
            title: "Draw any workflow",
            words:
              "The library drew every graph on this site, without ComfyUI or a browser. It finds a place for each node too, so that a small picture stays readable. The PNG holds its workflow: drop it on ComfyUI, and it opens there.",
            figure: Poster(h, { key: "poster", props: value })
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
    GetLinks.layer,
    GetLine.layer,
    GetAgent.layer,
    GetPool.layer,
    GetCuts.layer,
    GetPoster.layer,
    GetSamples.layer,
    GetKinds.layer
  ])
)
