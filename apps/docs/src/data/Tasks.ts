/** What people come to make, in words. */
import { Record, Schema } from "effect"
import { Task } from "./Collection.ts"

interface Words {
  /** After `Make`. */
  readonly made: string
  /** At the head of a lane. */
  readonly name: string
}

const words: Readonly<Record<Task, Words>> = {
  image: { made: "an image", name: "Image from words" },
  edit: { made: "an edited picture", name: "Edit of a picture" },
  follow: { made: "an image that follows another", name: "Image that follows another" },
  fill: { made: "a picture with a part repainted", name: "Part of a picture" },
  enlarge: { made: "a picture larger", name: "Larger picture" },
  separate: { made: "a cutout or a depth map", name: "Cutout or depth map" },
  video: { made: "a video", name: "Video from words" },
  animate: { made: "a video from a picture", name: "Video from a picture" },
  restage: { made: "a video from another one", name: "Video from a video" },
  sound: { made: "music or speech", name: "Music or speech" },
  shape: { made: "a 3D model", name: "3D model" },
  other: { made: "something else", name: "Something else" }
}

/** One task, or all of them side by side. */
export const Make = Schema.Literals([...Task.literals, "anything"])
export type Make = typeof Make.Type

export const madeOf = (make: Make): string => (make === "anything" ? "anything" : words[make].made)
export const nameOf = (task: Task): string => words[task].name
export const tasks: ReadonlyArray<Task> = Record.keys(words)
