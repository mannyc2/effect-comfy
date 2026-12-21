/**
 * The classes of ComfyUI whose own check (`VALIDATE_INPUTS`, in 0.46.4's
 * `nodes.py`, `nodes_audio.py`, `nodes_video.py` and `nodes_load_3d.py`)
 * looks for the file one of their inputs names, in place of ComfyUI's check
 * that the value is among the input's choices.
 */
import { Option, Predicate, Record } from "effect"

interface FileLoader {
  /** The input that names the file. */
  readonly input: string
  /** What the file is, as the check's reason says it: `Invalid image file: a.png`. */
  readonly kind: string
  /** Whether the check takes `""` and `none`, for no file. */
  readonly optional?: boolean
}

const image: FileLoader = { input: "image", kind: "image" }
const model3d: FileLoader = { input: "model_file", kind: "3D model", optional: true }

const loaders: Readonly<Record<string, FileLoader>> = {
  LoadImage: image,
  LoadImageMask: image,
  LoadImageOutput: image,
  LoadAudio: { input: "audio", kind: "audio" },
  LoadVideo: { input: "file", kind: "video" },
  LoadLatent: { input: "latent", kind: "latent" },
  Load3D: model3d,
  Load3DAdvanced: model3d
}

/** Whether `input` of `classType` names a file the class checks for itself. */
export const checksFile = (classType: string, input: string): boolean =>
  Option.exists(Record.get(loaders, classType), (loader) => loader.input === input)

/** The file a node of `classType` checks for, given its inputs: none when it names none. */
export const fileOf = (
  classType: string,
  inputs: Readonly<Record<string, unknown>>
): Option.Option<{ readonly input: string; readonly kind: string; readonly file: string }> =>
  Option.flatMap(Record.get(loaders, classType), ({ input, kind, optional }) =>
    Option.map(
      Option.filter(
        Record.get(inputs, input),
        (value): value is string =>
          Predicate.isString(value) && !(optional === true && (value === "" || value === "none"))
      ),
      (file) => ({ input, kind, file })
    )
  )
