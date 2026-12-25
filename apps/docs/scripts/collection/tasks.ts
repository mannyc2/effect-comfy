/** What a workflow of the gallery is for, and the model it is built around, by what the gallery says of it. Its nodes can say otherwise. */
import { Array, Option } from "effect"
import type { Task } from "../../src/data/Collection.ts"

/** What the gallery's index says of a workflow. */
export interface Listed {
  readonly title: string
  readonly group: string
  readonly tags: ReadonlyArray<string>
  readonly models?: ReadonlyArray<string>
}

// A title that says it is surer than the tags, of which some workflows have those of several tasks.
const titles: ReadonlyArray<readonly [task: Task, words: RegExp]> = [
  ["restage", /lip.?sync|character replacement|motion (?:transfer|control)|(?:reference|video|audio) to video/i],
  ["animate", /image to video|first.*last frame/i],
  ["video", /text to video/i],
  ["shape", /to (?:3d|model|mesh|material|gaussian)/i],
  [
    "separate",
    /remove background|background removal|segmentation|(?:depth|normal|albedo|geometry) estimation|lotus depth/i
  ],
  ["enlarge", /upscale/i],
  ["fill", /inpaint|outpaint/i],
  ["follow", /controlnet|(?:depth|canny|pose|scribble)\b.*(?:control|to image)|style reference/i],
  ["edit", /image edit/i]
]

// The first of these with a tag or a group of the workflow's says what it is for.
const tasks: ReadonlyArray<readonly [task: Task, names: ReadonlyArray<string>]> = [
  ["shape", ["3D & Textures", "3D", "Image to 3D", "3D Texturing", "Mesh Refinement"]],
  ["sound", ["Music & SFX", "Speech & Voice", "Text to Audio", "Text to Music", "Audio Editing", "Voice Cloning"]],
  ["enlarge", ["Image Upscale", "Video Upscale", "Frame Interpolation", "Restoration", "4x", "2x"]],
  [
    "separate",
    [
      "Remove Background",
      "Element Segmentation",
      "Layer Decompose",
      "Depth Estimation",
      "Normal Estimation",
      "Albedo Estimation"
    ]
  ],
  [
    "restage",
    [
      "Video to Video",
      "Video Edit",
      "Motion Control",
      "Character Replacement",
      "Lip Sync",
      "Audio to Video",
      "Reference to Video"
    ]
  ],
  ["animate", ["Image to Video", "FLF2V"]],
  ["video", ["Text to Video"]],
  ["fill", ["Inpainting", "Outpainting"]],
  ["follow", ["ControlNet", "Pose Map", "Depth", "Style Reference", "Layout"]],
  ["edit", ["Image Edit", "Relight", "Style Transfer"]],
  ["image", ["Text to Image"]],
  ["restage", ["Video", "Video Tools"]],
  ["edit", ["Image Tools"]]
]

export const taskOf = ({ group, tags, title }: Listed): Task =>
  Option.getOrElse(
    Option.map(
      Option.orElse(
        Array.findFirst(titles, ([, words]) => words.test(title)),
        () =>
          Array.findFirst(tasks, ([, names]) =>
            Array.some(names, (name) => name === group || Array.contains(tags, name))
          )
      ),
      ([task]) => task
    ),
    () => "other" as const
  )

// Names of a maker or of a whole line of models, given beside the one that says which.
const broad = ["None", "FLUX", "Wan", "Stability", "Qwen", "Hunyuan", "LTX", "Comfy"]

/** The model a workflow is built around, by the most telling name the gallery has for it. */
export const familyOf = ({ models = [] }: Listed): Option.Option<string> =>
  Option.orElse(
    Array.findFirst(models, (name) => !Array.contains(broad, name)),
    () => Array.findFirst(models, (name) => name !== "None")
  )
