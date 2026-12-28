/**
 * A pretend ComfyUI for trying the app with no graphics card and no models. It
 * paints the marked part in the colour that the words ask for, or a studio's paper
 * in that colour around a thing that is to stay, and makes the
 * mistakes a model makes: it redraws the whole picture a little, and in one try
 * of four it also changes something it was not asked to.
 *
 * @since 0.0.0
 */
import { Array, Duration, Effect, Layer, Option, Predicate, Record, String } from "effect"
import type { ComfyClient, ComfyConnection } from "effect-comfy"
import { FakeComfy, Samples } from "effect-comfy/testing"
import type { ApiWorkflow } from "effect-comfy/workflow"
import { extreme, smoothed } from "../picture/colour.ts"
import type { Matte, Picture } from "../picture/Picture.ts"
import * as Png from "../picture/png.ts"

/**
 * What the pretend ComfyUI runs: a plain inpainting workflow, as a person would
 * have it from ComfyUI's own examples.
 *
 * @since 0.0.0
 * @category workflows
 */
export const workflow: ApiWorkflow.ApiWorkflow = {
  "1": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Photo" } },
  "2": { class_type: "LoadImageMask", inputs: { image: "cat.png", channel: "red" }, _meta: { title: "Mask" } },
  "3": {
    class_type: "KSampler",
    inputs: {
      seed: 1,
      steps: 12,
      cfg: 4,
      sampler_name: "euler",
      scheduler: "normal",
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      negative: ["7", 0],
      latent_image: ["5", 0]
    }
  },
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sd_xl_base_1.0.safetensors" } },
  "5": {
    class_type: "VAEEncodeForInpaint",
    inputs: { pixels: ["1", 0], vae: ["4", 2], mask: ["2", 0], grow_mask_by: 6 }
  },
  "6": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["4", 1] }, _meta: { title: "What to change" } },
  "7": { class_type: "CLIPTextEncode", inputs: { text: "blurry", clip: ["4", 1] }, _meta: { title: "Negative" } },
  "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
  "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "retouch" } }
}

const objectInfo = {
  ...Samples.objectInfo,
  LoadImageMask: {
    name: "LoadImageMask",
    display_name: "Load Image (as Mask)",
    category: "mask",
    python_module: "nodes",
    output_node: false,
    input: { required: { image: [["cat.png"], { image_upload: true }], channel: [["alpha", "red", "green", "blue"]] } },
    input_order: { required: ["image", "channel"] },
    output: ["MASK"],
    output_is_list: [false],
    output_name: ["MASK"]
  },
  VAEEncodeForInpaint: {
    name: "VAEEncodeForInpaint",
    display_name: "VAE Encode (for Inpainting)",
    category: "latent/inpaint",
    python_module: "nodes",
    output_node: false,
    input: {
      required: {
        pixels: ["IMAGE"],
        vae: ["VAE"],
        mask: ["MASK"],
        grow_mask_by: ["INT", { default: 6, min: 0, max: 64, step: 1 }]
      }
    },
    input_order: { required: ["pixels", "vae", "mask", "grow_mask_by"] },
    output: ["LATENT"],
    output_is_list: [false],
    output_name: ["LATENT"]
  }
}

type Color = readonly [red: number, green: number, blue: number]

// The colours it knows. Of two that fit, the longer word wins: "dark green" before "green".
const colors: Readonly<Record<string, Color>> = {
  black: [34, 33, 36],
  white: [232, 229, 222],
  grey: [128, 128, 130],
  gray: [128, 128, 130],
  "light grey": [208, 207, 204],
  "light gray": [208, 207, 204],
  "pale blue": [178, 202, 220],
  sand: [216, 198, 166],
  beige: [218, 204, 180],
  charcoal: [58, 58, 62],
  navy: [32, 44, 86],
  blue: [44, 88, 170],
  teal: [22, 118, 120],
  turquoise: [48, 172, 170],
  green: [52, 122, 70],
  "dark green": [30, 74, 50],
  "forest green": [30, 80, 48],
  olive: [98, 100, 48],
  sage: [142, 158, 126],
  mint: [152, 208, 178],
  yellow: [226, 188, 52],
  mustard: [198, 146, 38],
  orange: [214, 112, 38],
  rust: [158, 74, 38],
  terracotta: [190, 98, 70],
  red: [176, 38, 40],
  burgundy: [98, 26, 42],
  pink: [222, 140, 160],
  purple: [104, 62, 140],
  lilac: [178, 156, 206],
  brown: [104, 68, 44],
  tan: [188, 146, 102],
  cream: [234, 222, 194],
  gold: [198, 158, 70],
  brass: [186, 150, 76],
  silver: [180, 184, 190]
}

const colorOf = (words: string): Color => {
  const said = String.toLowerCase(words)
  const known = Array.filter(Record.keys(colors), (name) => new RegExp(`\\b${name}\\b`, "u").test(said))
  const best = Array.reduce(known, "", (longest, name) => (name.length > longest.length ? name : longest))
  // It has to paint something for words it does not know, and terracotta is plain to see.
  return Option.getOrElse(Record.get(colors, best), () => colors["terracotta"]!)
}

// How much lighter than usual a colour gets before it shines.
const LIT = 1.2

const lightness = (red: number, green: number, blue: number) => 0.299 * red + 0.587 * green + 0.114 * blue

// Numbers that look random and are the same for the same seed.
const dice = (seed: number) => {
  let state = (seed ^ 0x9e3779b9) >>> 0 || 1
  return () => {
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    return state / 0xffffffff
  }
}

/** A round spot that fades to nothing at its rim. */
interface Smudge {
  readonly x: number
  readonly y: number
  readonly radius: number
}

const insideOf = ({ radius, x, y }: Smudge, px: number, py: number) => {
  const away = Math.hypot(px - x, py - y) / radius
  return away >= 1 ? 0 : (1 - away * away) ** 2
}

// A place that the mask leaves alone, for the try that changes what it should not.
const elsewhere = (mask: Matte, roll: () => number): Smudge | undefined => {
  const radius = Math.min(mask.width, mask.height) * 0.09
  const places = Array.makeBy(60, () => ({
    x: radius + roll() * (mask.width - radius * 2),
    y: radius + roll() * (mask.height - radius * 2),
    radius
  }))
  return Array.findFirst(places, ({ x, y }) =>
    Array.every(Array.range(0, 24), (i) => {
      const angle = (i / 24) * Math.PI * 2
      const reach = radius * (i % 2 === 0 ? 1.5 : 0.7)
      const px = Math.min(mask.width - 1, Math.max(0, Math.round(x + Math.cos(angle) * reach)))
      const py = Math.min(mask.height - 1, Math.max(0, Math.round(y + Math.sin(angle) * reach)))
      return mask.data[py * mask.width + px] === 0
    })
  ).pipe(Option.getOrUndefined)
}

// A model paints the thing, and not the room that it was given around it.
const thingIn = (mask: Matte): Matte => {
  const { height, width } = mask
  const room = Math.max(6, Math.round(Math.min(width, height) * 0.018))
  const inner = extreme(Float32Array.from(mask.data), width, height, room, "least")
  return { width, height, data: Uint8Array.from(smoothed(inner, width, height)) }
}

// Whether the mask takes everything around a thing: then it reaches most corners of the picture.
const isAround = ({ data, height, width }: Matte) =>
  Array.filter([0, width - 1, (height - 1) * width, height * width - 1], (at) => data[at]! > 0).length > 2

const between = (from: number, to: number, value: number) => {
  const share = Math.min(1, Math.max(0, (value - from) / (to - from)))
  return share * share * (3 - 2 * share)
}

// The shade a thing throws on the paper: its shape in a small copy, smeared out and moved down.
const shadeOf = (mask: Matte): ((x: number, y: number) => number) => {
  const columns = 120
  const rows = Math.max(1, Math.round((mask.height * columns) / mask.width))
  const drop = Math.round(rows * 0.035)
  let plane = Float32Array.from({ length: columns * rows }, (_, i) => {
    const y = Math.max(0, Math.floor(i / columns) - drop)
    const row = Math.min(mask.height - 1, Math.floor(((y + 0.5) * mask.height) / rows))
    const column = Math.min(mask.width - 1, Math.floor((((i % columns) + 0.5) * mask.width) / columns))
    return mask.data[row * mask.width + column]! > 0 ? 0 : 1
  })
  for (const reach of [5, 4, 3]) {
    for (const [step, count, length] of [
      [1, rows, columns],
      [columns, columns, rows]
    ] as const) {
      const next = new Float32Array(plane.length)
      const line = step === 1 ? columns : 1
      for (let n = 0; n < count; n++) {
        for (let i = 0; i < length; i++) {
          let sum = 0
          for (let j = -reach; j <= reach; j++) {
            sum += plane[n * line + Math.min(length - 1, Math.max(0, i + j)) * step]!
          }
          next[n * line + i * step] = sum / (2 * reach + 1)
        }
      }
      plane = next
    }
  }
  return (x, y) => {
    const [px, py] = [
      Math.min(columns - 1.001, Math.max(0, (x / mask.width) * columns - 0.5)),
      Math.min(rows - 1.001, Math.max(0, (y / mask.height) * rows - 0.5))
    ]
    const [left, top] = [Math.floor(px), Math.floor(py)]
    const at = top * columns + left
    const upper = plane[at]! + (plane[at + 1]! - plane[at]!) * (px - left)
    const under = Math.min(plane.length - 2, at + columns)
    const lower = plane[under]! + (plane[under + 1]! - plane[under]!) * (px - left)
    return upper + (lower - upper) * (py - top)
  }
}

// A sheet of a studio's paper around the thing, lit from one side.
const papered = (photo: Picture, mask: Matte, wanted: Color, seed: number): Picture => {
  const roll = dice(seed)
  const from = roll() < 0.5 ? 0.2 : 0.8
  const bend = 0.52 + roll() * 0.12
  const lit = 0.94 + roll() * 0.14
  const shade = shadeOf(mask)
  const { height, width } = photo
  const data = new Uint8ClampedArray(photo.data)
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const share = mask.data[i]! / 255
      if (share > 0) {
        const [across, down] = [x / width, y / height]
        const floor = between(bend - 0.16, bend + 0.16, down)
        const wall = 1.06 - 0.3 * Math.hypot((across - from) * 0.9, down - 0.25)
        const light = lit * (wall + (1.03 - 0.1 * Math.abs(across - from) - wall) * floor)
        const dark = 1 - 0.62 * shade(x, y) * (0.35 + 0.65 * floor)
        const grain = (((x * 7919 + y * 104729 + seed) % 7) - 3) * 0.35
        for (let c = 0; c < 3; c++) {
          const paper = wanted[c]! * light * dark + grain
          data[i * 4 + c] = photo.data[i * 4 + c]! * (1 - share) + paper * share
        }
      }
    }
  }
  return { width, height, data }
}

/**
 * The picture as the pretend model gives it back.
 *
 * @since 0.0.0
 * @category pictures
 */
export const paint = (photo: Picture, allowed: Matte, words: string, seed: number): Picture => {
  const roll = dice(seed)
  const wanted = colorOf(words)
  if (isAround(allowed)) {
    return papered(photo, allowed, wanted, seed)
  }
  const mask = thingIn(allowed)
  const tint = { light: 0.92 + roll() * 0.18, red: (roll() - 0.5) * 12, blue: (roll() - 0.5) * 12 }
  // What a VAE does to a picture that goes through it: a slight shift, and texture that is not quite the same.
  const drift = { red: (roll() - 0.4) * 5, green: (roll() - 0.5) * 4, blue: (roll() - 0.6) * 5 }
  const smudge = seed % 4 === 2 ? elsewhere(allowed, roll) : undefined
  let sum = 0
  let weight = 0
  for (let i = 0; i < mask.data.length; i++) {
    const share = mask.data[i]!
    if (share > 0) {
      sum += lightness(photo.data[i * 4]!, photo.data[i * 4 + 1]!, photo.data[i * 4 + 2]!) * share
      weight += share
    }
  }
  const usual = Math.max(weight === 0 ? 128 : sum / weight, 24)
  const data = new Uint8ClampedArray(photo.data.length)
  for (let y = 0, i = 0; y < photo.height; y++) {
    for (let x = 0; x < photo.width; x++, i++) {
      const at = i * 4
      const [red, green, blue] = [photo.data[at]!, photo.data[at + 1]!, photo.data[at + 2]!]
      const light = lightness(red, green, blue) / usual
      // Light and shade stay, and a shine goes toward white: it is the lamp's colour and not the thing's.
      const shine = Math.max(0, light - LIT) * 58
      const share = Math.max(mask.data[i]! / 255, smudge === undefined ? 0 : insideOf(smudge, x, y) * 0.8)
      const grain = (((x * 7919 + y * 104729 + seed) % 7) - 3) * 0.6
      const drawn = (color: number, warmth: number) => (color + warmth) * Math.min(light, LIT) * tint.light + shine
      data[at] = red + drift.red + grain + (drawn(wanted[0], tint.red) - red) * share
      data[at + 1] = green + drift.green + grain + (drawn(wanted[1], 0) - green) * share
      data[at + 2] = blue + drift.blue + grain + (drawn(wanted[2], tint.blue) - blue) * share
      data[at + 3] = 255
    }
  }
  return { width: photo.width, height: photo.height, data }
}

// What `LoadImage` hands on, and so what a model gives back, has no transparency.
const opaque = ({ data, height, width }: Picture): Picture => {
  const solid = new Uint8ClampedArray(data)
  for (let at = 3; at < solid.length; at += 4) {
    solid[at] = 255
  }
  return { width, height, data: solid }
}

const smaller = (picture: Picture, width: number): Picture => {
  const height = Math.max(1, Math.round((picture.height * width) / picture.width))
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from =
        (Math.floor((y * picture.height) / height) * picture.width + Math.floor((x * picture.width) / width)) * 4
      data.set(picture.data.subarray(from, from + 4), (y * width + x) * 4)
    }
  }
  return { width, height, data }
}

// The picture as it comes out of the noise, `share` of the way.
const developing = (picture: Picture, share: number, roll: () => number): Picture => {
  const data = new Uint8ClampedArray(picture.data)
  const noise = (1 - share) ** 1.4
  for (let at = 0; at < data.length; at += 4) {
    const speck = roll() * 255
    for (let c = 0; c < 3; c++) {
      data[at + c] = data[at + c]! * (1 - noise) + speck * noise
    }
  }
  return { ...picture, data }
}

const inputOf = (prompt: FakeComfy.Prompt, node: string, input: string): unknown =>
  Option.getOrUndefined(Option.flatMap(Record.get(prompt.workflow, node), ({ inputs }) => Record.get(inputs, input)))

const steps = 12

// As with a real model, the first try waits until it is loaded.
const LOADING = Duration.seconds(3)

const outcomeOf = Effect.fnUntraced(function* (prompt: FakeComfy.Prompt, isFirst: boolean) {
  const fake = yield* FakeComfy.Fake
  const uploads = yield* fake.uploads
  const uploaded = (name: unknown) =>
    Option.match(
      Array.findFirst(uploads, ({ file }) => file.filename === name),
      {
        onNone: () => Effect.succeedNone,
        onSome: ({ bytes }) => Png.read(bytes)
      }
    )
  const photo = yield* uploaded(inputOf(prompt, "1", "image"))
  const marked = yield* uploaded(inputOf(prompt, "2", "image"))
  if (Option.isNone(photo) || Option.isNone(marked) || photo.value.width !== marked.value.width) {
    return FakeComfy.Outcome.cases.Default.make({})
  }
  const text = inputOf(prompt, "6", "text")
  const words = Predicate.isString(text) ? text : ""
  const drawn = inputOf(prompt, "3", "seed")
  const seed = Predicate.isNumber(drawn) ? drawn : 1
  // Words that make it fail as ComfyUI does, to see what the page says then.
  if (String.includes(words, "too big")) {
    return FakeComfy.Outcome.cases.Fail.make({
      nodeId: "3",
      exceptionType: "torch.OutOfMemoryError",
      message: "Allocation on device 0 would exceed allowed memory. (out of memory)"
    })
  }
  const mask: Matte = {
    width: marked.value.width,
    height: marked.value.height,
    data: Uint8Array.from({ length: marked.value.width * marked.value.height }, (_, i) => marked.value.data[i * 4]!)
  }
  const painted = paint(opaque(photo.value), mask, words, seed)
  const small = smaller(painted, 320)
  const roll = dice(seed + 1)
  // Two prompts can have one seed, so the words are in the name too.
  const file = {
    filename: `retouch_${seed}_${String.replace(words, /[^a-z0-9]+/giu, "-")}.png`,
    subfolder: "",
    type: "output" as const
  }
  const progress = yield* Effect.forEach(Array.range(1, steps), (step) =>
    Effect.map(Png.write(developing(small, step / steps, roll)), (image) => ({
      value: step,
      max: steps,
      takes: Duration.millis(190),
      preview: { format: "png" as const, image }
    }))
  )
  return FakeComfy.Outcome.cases.Succeed.make({
    outputs: { "9": { images: [file] } },
    files: [{ file, bytes: yield* Png.write(painted) }],
    progress: {
      ...(isFirst ? { "4": [{ value: 1, max: 1, takes: LOADING }] } : {}),
      "3": progress
    }
  })
})

/**
 * The pretend ComfyUI, in this program's memory.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer: Layer.Layer<FakeComfy.Fake | ComfyConnection.ComfyConnection | ComfyClient.ComfyClient> =
  Layer.suspend(() => {
    let prompts = 0
    return FakeComfy.layerClientWith({
      objectInfo,
      onPrompt: (prompt) => {
        prompts++
        return outcomeOf(prompt, prompts === 1)
      }
    })
  })
