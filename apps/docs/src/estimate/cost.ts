/**
 * What a workflow takes, worked out from its models and its settings.
 *
 * A run has three parts that need the card's memory one after the other:
 * reading the prompt, making the picture, and turning what the model made into
 * pixels. How much each needs is what ComfyUI 0.50.0 itself reckons with
 * (`comfy/model_base.py` and `comfy/sd.py`). ComfyUI says nothing about time.
 * That was fitted to what people have measured, and is a guess for all others.
 */
import { Array, Number, Option, Order, Record } from "effect"
import type { Cost, Task } from "../data/Collection.ts"
import type { ModelFile } from "../data/RecipePage.ts"
import { activeOf } from "./active.ts"
import { bytesEach, type Maker, makerOf, unknown } from "./makers.ts"
import { type Pass, passesOf } from "./passes.ts"
import type { Api } from "./settings.ts"

const gigabyte = 2 ** 30

/** What an input to a run is worth when the workflow doesn't say it. */
interface Usual {
  readonly steps: number
  /** In millions. */
  readonly pixels: number
  readonly frames: number
}

const still = (steps: number, pixels: number): Usual => ({ steps, pixels, frames: 1 })

const usual: Readonly<Record<Task, Usual>> = {
  image: still(20, 1),
  edit: still(8, 1),
  follow: still(12, 1),
  fill: still(20, 1),
  enlarge: still(1, 4),
  separate: still(1, 1),
  video: { steps: 20, pixels: 0.4, frames: 81 },
  animate: { steps: 12, pixels: 0.4, frames: 81 },
  restage: { steps: 8, pixels: 0.4, frames: 81 },
  sound: still(50, 0.4),
  shape: still(30, 0.8),
  other: still(1, 0.4)
}

// Of a checkpoint with all in one file, about this much is the model. The rest reads the prompt and makes the pixels.
const ofCheckpoint = { model: 0.7, words: 0.25, pixels: 0.05 }

// The seconds that an RTX 4090 takes for each billion weights and each thousand pieces of a picture. The more pieces
// there are, the longer each takes, since every one is compared with all. Fitted to measurements of FLUX.1, Qwen-Image,
// Wan 2.2 and LTX-2.5 that people have published.
const pace = 0.0091
const crowd = 20
// What the prompt adds to the pieces, in thousands.
const prompt = 0.5
const unetPace = 0.6

// Seconds for a million pixels of one frame, and for one of the models whose latent is a 32nd of the size.
const decodingPace = { usual: 0.13, small: 0.035 }

// Bytes for each pixel while decoding, in `comfy/sd.py`: 2,178 values of 2 bytes, and 7,000 for the models of video.
// It decodes in tiles where that has no room, so the most that it needs is less than this.
const decodingRoom = { still: 2178 * 2, video: 7000 * 2 }

// `minimum_inference_memory` in `comfy/model_management.py`, which is also what reading a prompt is given.
const leastRoom = 0.8

const folderIs =
  (folders: ReadonlyArray<string>) =>
  (file: ModelFile): boolean =>
    Array.contains(folders, file.folder)
const isMain = folderIs(["diffusion_models", "unet", "checkpoints", "diffusers"])
const isBeside = folderIs(["controlnet", "model_patches"])
const isVae = folderIs(["vae"])

const bytesOf = ({ bytes = 0 }: ModelFile): number => bytes

/** As it is in memory, where ComfyUI keeps no weight in more than 2 bytes. */
const sizeOf = (file: ModelFile): number => (bytesOf(file) * Math.min(1, 2 / bytesEach(file.file))) / gigabyte

const most = (values: ReadonlyArray<number>): number => Math.max(0, ...values)

interface Work {
  readonly steps: number
  readonly seconds: number
  readonly looks: number
  readonly model: number
  readonly room: number
  /** Of one frame, in millions. */
  readonly pixels: number
  /** All that it makes, those of a batch too. */
  readonly frames: number
  readonly maker: Maker
  readonly isRough: boolean
}

/** Frames as they are in the latent: the first by itself, then a few in each. */
const framesIn = (frames: number, each: number): number => (frames <= 1 ? 1 : 1 + Math.ceil((frames - 1) / each))

const workOf = (
  pass: Pass,
  options: {
    readonly files: ReadonlyArray<ModelFile>
    readonly family: string | undefined
    readonly task: Task
    readonly hasReader: boolean
  }
): Work => {
  const { family, files, hasReader, task } = options
  const file = Option.orElse(
    Option.flatMap(pass.file, (name) => Array.findFirst(files, (each) => each.file === name)),
    () =>
      Array.head(Array.sort(Array.filter(files, (each) => isMain(each)), Order.flip(Order.mapInput(Number.Order, bytesOf))))
  )
  const named = Option.flatMap(file, (each) => makerOf(each.file, family))
  const maker = Option.getOrElse(named, () => unknown)
  const share = Option.exists(file, ({ folder }) => folder === "checkpoints")
    ? ofCheckpoint.model + (hasReader ? ofCheckpoint.words : 0)
    : 1
  const pixels = Option.match(pass.size, { onNone: () => usual[task].pixels, onSome: (size) => size.pixels })
  const batch = Option.match(pass.size, { onNone: () => 1, onSome: (size) => size.batch })
  const frames = Option.getOrElse(
    Option.flatMap(pass.size, (size) => size.frames),
    () => usual[task].frames
  )
  const places = framesIn(frames, maker.frames)
  const pieces = (pixels * 1000) / maker.token ** 2
  // The older kind looks at each frame of a video by itself.
  const [together, apart] = maker.isUnet === true ? [1, places] : [places, 1]
  const all = pieces * (together + pass.references) + prompt
  const billions = Option.match(file, {
    onNone: () => 0,
    onSome: (each) => (bytesOf(each) * share) / bytesEach(each.file) / 1e9
  })
  return {
    steps: Math.max(1, Math.round(Option.getOrElse(pass.steps, () => usual[task].steps))),
    seconds:
      billions *
      all *
      (1 + all / crowd) *
      (maker.isUnet === true ? pace * unetPace : pace) *
      (apart * batch * pass.looks),
    looks: pass.looks,
    model: Option.match(file, { onNone: () => 0, onSome: (each) => sizeOf(each) * share }),
    // `memory_required` in `comfy/model_base.py`: a hundredth of a MiB for each byte of the latent, times the factor.
    room: Math.max(
      leastRoom,
      (((pixels * 1_000_000) / maker.latent ** 2) * (places + pass.references) * batch * 2 * 0.01 * maker.room) / 1024
    ),
    pixels,
    frames: frames * batch,
    maker,
    isRough: Option.isNone(named) || Option.isNone(pass.steps) || Option.isNone(pass.size)
  }
}

/** The files that a node reads together, such as two text encoders, are in the card's memory together. */
const readersOf = (api: Api, files: ReadonlyArray<ModelFile>): ReadonlyArray<number> =>
  Array.map(Record.values(api), ({ inputs }) =>
    Number.sumAll(
      Array.map(
        Array.filter(
          files,
          ({ file, folder }) =>
            Array.contains(["text_encoders", "clip", "clip_vision", "audio_encoders"], folder) &&
            Array.contains(Record.values(inputs), file)
        ),
        (file) => sizeOf(file)
      )
    )
  )

const round = (value: number, digits: number): number => Number.round(value, digits)

/** The files that a run reads: those that are given to a node that runs. */
export const readBy = (active: Api, models: ReadonlyArray<ModelFile>): ReadonlyArray<ModelFile> => {
  const given = Array.flatMap(Record.values(active), ({ inputs }) => Record.values(inputs))
  return Array.filter(models, ({ file }) => Array.contains(given, file))
}

/** One without a sampler still runs its model once. */
const once: Pass = {
  node: "",
  steps: Option.none(),
  looks: 1,
  size: Option.none(),
  references: 0,
  file: Option.none()
}

/** Turning what a sampler made into pixels: the seconds that takes, and the memory without the model for it. */
const decodingOf = ({ frames, maker, pixels }: Work): { readonly seconds: number; readonly room: number } => {
  const isSmall = maker.latent === 32
  return {
    seconds: pixels * frames * (isSmall ? decodingPace.small : decodingPace.usual),
    // The frames of a video are decoded a few at a time, so only the size of one counts.
    room: (pixels * 1_000_000 * (frames > 4 && !isSmall ? decodingRoom.video : decodingRoom.still)) / gigabyte
  }
}

export const costOf = (options: {
  readonly workflow: Api
  readonly models: ReadonlyArray<ModelFile>
  readonly task: Task
  readonly family?: string | undefined
  readonly preferred: number
  /** What to go by if nothing says how large any of its files is. */
  readonly like?: Cost
}): Cost => {
  const { family, like, models, preferred, task } = options
  if (like !== undefined && models.length > 0 && Array.every(models, ({ bytes }) => bytes === undefined)) {
    return { ...like, isRough: true }
  }
  const workflow = activeOf(options.workflow)
  const files = readBy(workflow, models)
  const readers = most(readersOf(workflow, files))
  const hasReader = readers > 0
  const passes = passesOf(workflow)
  const works = Array.map(Array.isReadonlyArrayNonEmpty(passes) ? passes : Array.of(once), (pass) =>
    workOf(pass, { files, family, task, hasReader })
  )
  const steps = Number.sumAll(Array.map(works, (work) => work.steps))
  const seconds = Number.sumAll(Array.map(works, (work) => work.steps * work.seconds))
  const looks = Number.sumAll(Array.map(works, (work) => work.steps * work.looks)) / steps
  const largest = Array.max(
    works,
    Order.mapInput(Number.Order, (work: Work) => work.model + work.room)
  )
  const whole = most(Array.map(Array.filter(files, ({ folder }) => folder === "checkpoints"), (file) => sizeOf(file)))
  const words = Math.max(readers, hasReader ? 0 : whole * ofCheckpoint.words) + leastRoom
  const model = largest.model + Number.sumAll(Array.map(Array.filter(files, (file) => isBeside(file)), (file) => sizeOf(file)))
  const pixels = decodingOf(
    Array.max(
      works,
      Order.mapInput(Number.Order, (work: Work) => work.pixels * work.frames)
    )
  )
  const decoding =
    pixels.room + most([...Array.map(Array.filter(files, (file) => isVae(file)), (file) => sizeOf(file)), whole * ofCheckpoint.pixels])
  const isRough =
    task === "sound" ||
    task === "shape" ||
    Array.some(works, (work) => work.isRough) ||
    Array.some(files, ({ bytes, isGuess = false }) => bytes === undefined || isGuess) ||
    // How much a model writes is up to the model.
    Array.some(Record.values(workflow), ({ class_type: classType }) => /^TextGenerate/.test(classType))
  return {
    ...(family !== undefined && { family }),
    files: round(Number.sumAll(Array.map(files, (file) => bytesOf(file))) / 1e9, 2),
    once: round(0.5 + words * 0.03 + pixels.seconds, 2),
    step: round(seconds / steps, 3),
    steps,
    looks: round(looks, 2),
    words: round(words, 1),
    model: round(model, 1),
    room: round(largest.room, 1),
    decoding: round(decoding, 1),
    memory: round(Math.max(words, model + largest.room), 1),
    ...(isRough && { isRough: true as const }),
    preferred
  }
}
