/**
 * The one file that a command and an agent take: the workflow as ComfyUI's
 * editor saves it, which also says what can be set in it, and by which name.
 */
import { Array, Option, Predicate, Record, String } from "effect"
import { Template } from "effect-comfy/workflow"
import { jsonOf } from "../value/json.ts"
import { aboutInput, type Picked } from "./fn.ts"
import { freeName, kebabCase } from "./names.ts"
import type { Media, Offer } from "./offers.ts"
import { addressOf } from "./places.ts"

/** Something that a command sets. A setting is for one input, so what sets more than one is more than one. */
export interface Parameter {
  readonly name: string
  readonly offer: Offer
  readonly address: string
  /** The one that it has to be the same as. */
  readonly as: Option.Option<string>
}

export const parametersOf = (picked: ReadonlyArray<Picked>): ReadonlyArray<Parameter> => {
  const taken = Array.map(picked, ({ name }) => name)
  return Array.flatMap(picked, ({ name, offer }) =>
    Array.map(offer.places, (place, index) => ({
      name: index === 0 ? name : freeName(name, taken, index + 1),
      offer,
      address: addressOf(place),
      as: index === 0 ? Option.none() : Option.some(name)
    }))
  )
}

const files: Readonly<Record<Media, string>> = {
  image: "An image: its name in ComfyUI’s input folder, or the file itself.",
  video: "A video: its name in ComfyUI’s input folder, or the file itself.",
  audio: "A sound file: its name in ComfyUI’s input folder, or the file itself.",
  model: "The name of a 3D model in ComfyUI’s input folder."
}

/** What an agent is told of an input. */
export const saidOf = ({ as, offer }: Parameter, picked: ReadonlyArray<Picked>): string =>
  Option.match(as, {
    onSome: (name) => `The same as ${name}.`,
    onNone: () =>
      offer.role === "prompt"
        ? Array.some(picked, (each) => each.offer.media !== undefined)
          ? "What to make of what it is given, in words."
          : "What to make, in words."
        : offer.role === "seed"
          ? "Another number makes another result. Without one it is a new one each time."
          : offer.media !== undefined
            ? files[offer.media]
            : aboutInput(offer, false)
  })

/** The names and what is said of them, as a workflow's file holds them. */
export const settingsOf = (about: string, picked: ReadonlyArray<Picked>): Template.Settings => ({
  description: about,
  params: Record.fromEntries(
    Array.map(parametersOf(picked), (parameter) => {
      const description = saidOf(parameter, picked)
      return [parameter.name, { input: parameter.address, ...(description !== "" && { description }) }] as const
    })
  )
})

/** The file is named after the function, and so is what an agent calls. */
export const fileNameOf = (name: string): string => `${kebabCase(name)}.json`

/** The workflow's file with those names in it. */
export const withSettings = (editor: unknown, settings: Template.Settings): string => {
  const file = Predicate.isObject(editor) ? editor : {}
  const extra = Predicate.hasProperty(file, "extra") && Predicate.isObject(file.extra) ? file.extra : {}
  return jsonOf({ ...file, extra: { ...extra, [Template.settingsKey]: settings } })
}
