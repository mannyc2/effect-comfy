/** What a workflow is for, by the nodes in it. The gallery says it of its own, and nobody of the others. */
import { Array, Option, Predicate, Record } from "effect"
import type { Task } from "../data/Collection.ts"
import type { Api } from "../estimate/settings.ts"

const isLink = (value: unknown): value is readonly [string, number] =>
  Array.isArray(value) && value.length === 2 && Predicate.isString(value[0])

/** The classes of the nodes that a node is made from, and its own. */
const behind = (api: Api, end: string): ReadonlySet<string> => {
  const seen = new Set<string>()
  const classes = new Set<string>()
  const queue = [end]
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const node = Option.getOrUndefined(Record.get(api, id))
    if (node !== undefined && !seen.has(id)) {
      seen.add(id)
      classes.add(node.class_type)
      queue.push(
        ...Array.map(
          Array.filter(Record.values(node.inputs), (each) => isLink(each)),
          ([source]) => source
        )
      )
    }
  }
  return classes
}

const samples = /Sampler(?!Select)|TextTo|ToVideo|ToImage/
const enlarges = /SeedVR2|VSR|FrameInterpolat|RIFE|FILM|UltimateSDUpscale/
const separates = /RemoveBackground|RMBG|BiRefNet|Marigold|Lotus|DA3|DepthAnything|MoGe|SDPose|DWPose|Layered/
const makesShape = /^(?:Save|Preview|Export)(?:GLB|3D|Mesh|Trimesh)|^Hunyuan3D/i
const makesVideo = /^(?:SaveVideo|SaveWEBM|SaveAnimated|CreateVideo|PreviewVideo)|VideoCombine/
const makesSound = /^(?:Save|Preview)Audio/
const makesPicture = /^(?:Save|Preview)Image|Image.*Sav|Sav.*Image/i
const readsVideo = /LoadVideo|VideoLoad/
const readsSound = /LoadAudio/
const readsPicture = /LoadImage(?!Mask)|ImageLoad/

const some = (classes: ReadonlySet<string>, pattern: RegExp): boolean =>
  Array.some(Array.fromIterable(classes), (name) => pattern.test(name))

const ofPicture: ReadonlyArray<readonly [Task, RegExp]> = [
  ["fill", /Inpaint|SetLatentNoiseMask|ImagePadForOutpaint|DifferentialDiffusion/i],
  ["follow", /ControlNet|IPAdapter|StyleModel|unCLIP|^Canny$|T2IAdapter/i],
  ["edit", /ReferenceLatent|TextEncodeQwenImageEdit|Kontext|InstructPix|ImageEdit|OmniGen/i]
]

/** The end that a workflow is for: the one that most of it leads to. */
const ends = (api: Api): ReadonlyArray<ReadonlySet<string>> => {
  const used = new Set(
    Array.flatMap(Record.values(api), ({ inputs }) =>
      Array.map(
        Array.filter(Record.values(inputs), (item) => isLink(item)),
        ([source]) => source
      )
    )
  )
  return Array.map(
    Array.filter(Record.keys(api), (id) => !used.has(id)),
    (id) => behind(api, id)
  )
}

export const taskOf = (api: Api): Task => {
  const all = ends(api)
  const classes = Array.reduce(all, new Set<string>(), (most, each) => (each.size > most.size ? new Set(each) : most))
  const has = (pattern: RegExp) => some(classes, pattern)
  const reads = has(readsPicture)
  if (has(makesShape)) {
    return "shape"
  }
  if (has(enlarges)) {
    return "enlarge"
  }
  if (has(/Inpaint|Outpaint/)) {
    return "fill"
  }
  if (has(makesVideo)) {
    return has(readsVideo) || has(readsSound) ? "restage" : reads ? "animate" : "video"
  }
  if (has(makesSound)) {
    return "sound"
  }
  if (!Array.some(Record.values(api), ({ class_type: name }) => makesPicture.test(name))) {
    return "other"
  }
  const isPrompted = has(/TextEncode|^CLIPText/)
  if (has(separates) && (!isPrompted || has(/Layered/))) {
    return "separate"
  }
  if (!has(samples)) {
    return has(/Upscale|ImageScale/) ? "enlarge" : has(/Mask|Segment|Depth|Normal|Pose/) ? "separate" : "other"
  }
  if (reads && has(/^ImageUpscaleWithModel/)) {
    return "enlarge"
  }
  return !reads
    ? "image"
    : Option.match(
        Array.findFirst(ofPicture, ([, pattern]) => has(pattern)),
        // It starts from a picture, and goes on from there.
        { onNone: () => "edit", onSome: ([task]) => task }
      )
}
