/** What people come to make, in words. */
import { Array, Record, Schema, String } from "effect"
import { type Recipe, Task } from "./Collection.ts"

interface Words {
  /** After `Make`. */
  readonly made: string
  /** At the head of a lane. */
  readonly name: string
  /** What people who know ComfyUI call it, for them to find it. */
  readonly also?: string
}

const words: Readonly<Record<Task, Words>> = {
  image: { made: "an image", name: "Image from words", also: "text to image txt2img t2i" },
  edit: { made: "an edited picture", name: "Edit of a picture", also: "image to image img2img i2i" },
  follow: {
    made: "an image that follows another",
    name: "Image that follows another",
    also: "image to image img2img i2i"
  },
  fill: { made: "a picture with a part repainted", name: "Part of a picture", also: "inpainting" },
  enlarge: { made: "a picture larger", name: "Larger picture", also: "upscaler upscaling super resolution" },
  separate: { made: "a cutout or a depth map", name: "Cutout or depth map" },
  video: { made: "a video", name: "Video from words", also: "text to video txt2vid t2v" },
  animate: { made: "a video from a picture", name: "Video from a picture", also: "image to video img2vid i2v" },
  restage: { made: "a video from another one", name: "Video from a video", also: "video to video vid2vid v2v" },
  sound: { made: "music or sounds", name: "Music or sounds", also: "text to music song audio" },
  shape: { made: "a 3D model", name: "3D model", also: "image to 3d mesh" },
  other: { made: "something else", name: "Something else" }
}

/** One task, or all of them side by side. */
export const Make = Schema.Literals([...Task.literals, "anything"])
export type Make = typeof Make.Type

export const madeOf = (make: Make): string => (make === "anything" ? "anything" : words[make].made)
export const nameOf = (task: Task): string => words[task].name
export const tasks: ReadonlyArray<Task> = Record.keys(words)

/** Words that someone may look for a workflow by, next to those that the site has for it. */
export const alsoCalled = ({ parts, task, title }: Pick<Recipe, "parts" | "task" | "title">): string =>
  Array.join(
    Array.filter(
      [
        words[task].also ?? "",
        // What follows the edges of a picture can follow the lines of a drawing.
        Array.contains(parts, "edge detection") ? "canny line art lineart scribble sketch drawing" : "",
        String.includes(title, "Remove Background") ? "background removal rembg matting cutout" : ""
      ],
      (each) => String.isNonEmpty(each)
    ),
    " "
  )
