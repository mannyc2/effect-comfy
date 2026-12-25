/**
 * What a model file's name looks like, wherever in a workflow it is.
 */
import { String } from "effect"

const ending = /\.(?:safetensors|sft|ckpt|pt2?|pth|bin|pkl|gguf|onnx)$/iu

/**
 * A path inside a model folder, on one line. An absolute one tells where
 * someone keeps their files, and so does one that leaves the folder (`..`).
 */
export const modelFile = new RegExp(
  `^(?![~\\\\/])(?!(?:.*[\\\\/])?\\.\\.[\\\\/])[^\\p{Cc}:*?"<>|]{1,250}${ending.source}`,
  "iu"
)

/** Whether a text is a model file's name. */
export const isModelFile = (text: string): boolean => modelFile.test(text)

/** The name of a model without its folders, which can tell whom it was made for, and its ending. */
export const modelName = (file: string): string => String.replace(String.replace(file, /^.*[\\/]/su, ""), ending, "")
