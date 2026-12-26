/**
 * The collection: each workflow as a recipe, with what it makes, what it is
 * set to, what it resembles and what others set the same things to.
 * `scripts/collection` writes it, and the site reads it.
 */
import { Schema } from "effect"
import { Value } from "./Doc.ts"

/** What people come to make. */
export const Task = Schema.Literals([
  "image",
  "edit",
  "follow",
  "fill",
  "enlarge",
  "separate",
  "video",
  "animate",
  "restage",
  "sound",
  "shape",
  "other"
])
export type Task = typeof Task.Type

/** The settings that decide what a run costs and gives, where the workflow has them. */
export const Settings = Schema.Struct({
  steps: Schema.optionalKey(Schema.Finite),
  guidance: Schema.optionalKey(Schema.Finite),
  /** Each step also looks at the negative prompt, so it runs the model twice. ComfyUI leaves that out at a `cfg` of 1. */
  compared: Schema.optionalKey(Schema.Literal(true)),
  sampler: Schema.optionalKey(Schema.String),
  scheduler: Schema.optionalKey(Schema.String),
  width: Schema.optionalKey(Schema.Finite),
  height: Schema.optionalKey(Schema.Finite),
  frames: Schema.optionalKey(Schema.Finite)
})
export type Settings = typeof Settings.Type

/** What is known of a run beside its cost, for a workflow that someone measured. */
export const Measured = Schema.Struct({
  /** How much of the computer's own memory ComfyUI took, in GB. */
  computer: Schema.Finite,
  /** The same run with only so much of the card's memory left, from the most to the least. */
  smaller: Schema.Array(
    Schema.Struct({
      /** In GB. */
      memory: Schema.Finite,
      /** How many times as long it took. `null` if it ran out of memory. */
      times: Schema.NullOr(Schema.Finite),
      /** Someone stopped it at that time, so it takes longer. */
      isCut: Schema.optionalKey(Schema.Literal(true))
    })
  ),
  /** How many times as long it took on other cards, by their ids, where it ran on them. */
  cards: Schema.Record(Schema.String, Schema.Finite)
})
export type Measured = typeof Measured.Type

/**
 * What a run costs on the GPU that the others are compared with. For the
 * workflows in `workflows/measured.json` it is measured. For all others
 * `scripts/collection/costs.ts` estimates it.
 */
export const Cost = Schema.Struct({
  /** Seconds to read the model files, when they are not in memory. */
  load: Schema.Finite,
  /** Seconds for all that runs once: reading the prompt, turning the result into a picture. */
  once: Schema.Finite,
  /** Seconds for one step, at the size the recipe has. */
  step: Schema.Finite,
  steps: Schema.Int,
  /** The most memory in use, in GB. ComfyUI uses more of a card that has more. */
  memory: Schema.Finite,
  measured: Schema.optionalKey(Measured)
})
export type Cost = typeof Cost.Type

/** One workflow, as much of it as a view of all of them needs. */
export const Recipe = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  task: Task,
  /** The model it is built around, such as `FLUX.1`. */
  family: Schema.optionalKey(Schema.String),
  /** The day it was published, as `2026-01-31`. */
  date: Schema.String,
  /** How often it was used, as ComfyUI's gallery counts that. */
  opened: Schema.Int,
  /** The size of all its model files. */
  bytes: Schema.Finite,
  nodes: Schema.Int,
  /** What it is made of, in words: `LoRA`, `ControlNet`. */
  parts: Schema.Array(Schema.String),
  settings: Settings,
  cost: Cost,
  /** Its picture is at `/collection/<id>.webp`. */
  picture: Schema.Struct({ width: Schema.Int, height: Schema.Int }),
  /** Where it is among the others when what is alike is close: both from 0 to 1. */
  place: Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
  /** The ids of the few that are most like it. */
  kin: Schema.Array(Schema.String)
})
export type Recipe = typeof Recipe.Type

export const Collection = Schema.Struct({
  /** The commit of ComfyUI's gallery that it was read from. */
  source: Schema.String,
  recipes: Schema.Array(Recipe)
})
export type Collection = typeof Collection.Type

/** One setting that differs. A side is missing when that workflow has no such setting. */
export const Difference = Schema.Struct({
  setting: Schema.String,
  from: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String])),
  to: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String]))
})
export type Difference = typeof Difference.Type

/** A workflow close to another, and what turns the one into the other. */
export const Neighbor = Schema.Struct({
  id: Schema.String,
  /** 1 for the same parts. */
  likeness: Schema.Finite,
  adds: Schema.Array(Schema.String),
  drops: Schema.Array(Schema.String),
  differences: Schema.Array(Difference)
})
export type Neighbor = typeof Neighbor.Type

/** How often each value of a setting is used, most often first. */
export const Usage = Schema.Struct({
  classType: Schema.String,
  input: Schema.String,
  values: Schema.Array(Schema.Struct({ value: Value, count: Schema.Int }))
})
export type Usage = typeof Usage.Type
