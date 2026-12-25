/**
 * Three nodes with two links between them, in every way that these can go. The
 * build has the compiler read the code of each, and ComfyUI's check its JSON.
 */
import { Schema } from "effect"
import { Scene } from "effect-diagram"
import { Box, Code, Point } from "../../data/Doc.ts"

/** The outputs, by the names that the code gives them. */
export const Source = Schema.Literals(["model", "clip", "vae", "latent"])
export type Source = typeof Source.Type
/** The inputs of the node that decodes the picture. */
export const Target = Schema.Literals(["samples", "vae"])
export type Target = typeof Target.Type

export const Links = Schema.Struct({ samples: Source, vae: Source })
export type Links = typeof Links.Type

/** Where a socket is, and the type that it gives or takes, with the color the editor has for it. */
const Socket = Schema.Struct({ ...Point.fields, type: Schema.String, color: Schema.String })

/** The nodes as ComfyUI shows them, without the links, and where their sockets are. */
export const Board = Schema.Struct({
  scene: Scene.Schema,
  sources: Schema.Struct({ model: Socket, clip: Socket, vae: Socket, latent: Socket }),
  targets: Schema.Struct({ samples: Socket, vae: Socket }),
  /** The node that the links go to. */
  node: Box
})
export type Board = typeof Board.Type

export const Way = Schema.Struct({
  links: Links,
  code: Code,
  /** The two links as ComfyUI is sent them. */
  json: Schema.Struct({ samples: Schema.String, vae: Schema.String }),
  /** What ComfyUI answers when it is sent wrong ones: a line for each. */
  answers: Schema.Array(Schema.String)
})
export type Way = typeof Way.Type

export const Wiring = Schema.Struct({
  boards: Schema.Struct({ wide: Board, narrow: Board }),
  ways: Schema.Array(Way)
})
export type Wiring = typeof Wiring.Type

export const right: Links = { samples: "latent", vae: "vae" }
