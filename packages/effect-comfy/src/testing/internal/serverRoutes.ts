/** What ComfyUI says of itself, its node classes, its models and its templates. */
import { Array, Effect, Layer, Option, Record, Ref, String } from "effect"
import { HttpRouter } from "effect/http"
import { empty, json, queryParam } from "./answers.ts"
import { gallery, nodeReplacements, systemStats } from "./fixtures.ts"
import { embeddings, legacyFolders, metadataByFolder, models, nodeClasses } from "./nodeClasses.ts"
import { FakeState, features } from "./state.ts"

/** What ComfyUI has under `/api` too. */
export const ServerRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/system_stats",
    Effect.map(FakeState, (state) => json(state.options.systemStats ?? systemStats))
  ),
  HttpRouter.add(
    "GET",
    "/object_info",
    Effect.map(nodeClasses, (classes) => json(classes))
  ),
  HttpRouter.add(
    "GET",
    "/object_info/:nodeClass",
    Effect.gen(function* () {
      const { nodeClass = "" } = yield* HttpRouter.params
      const state = yield* FakeState
      yield* Ref.update(state.classRequests, (all) => [...all, nodeClass])
      // ComfyUI answers a class it does not have with an empty object.
      return json(
        Option.match(Record.get(yield* nodeClasses, nodeClass), {
          onNone: () => ({}),
          onSome: (definition) => ({ [nodeClass]: definition })
        })
      )
    })
  ),
  HttpRouter.add(
    "GET",
    "/features",
    Effect.map(features, (flags) => json(flags))
  ),
  HttpRouter.add(
    "GET",
    "/node_replacements",
    Effect.map(FakeState, (state) => json(state.options.nodeReplacements ?? nodeReplacements))
  ),
  HttpRouter.add("GET", "/users", json({ storage: "server", migrated: true })),
  HttpRouter.add("GET", "/settings", json({ "Comfy.TutorialCompleted": true })),
  HttpRouter.add(
    "GET",
    "/models",
    Effect.map(models, (folders) => json(Record.keys(folders)))
  ),
  HttpRouter.add(
    "GET",
    "/models/:folder",
    Effect.gen(function* () {
      const { folder = "" } = yield* HttpRouter.params
      return Option.match(Record.get(yield* models, folder), {
        onNone: () => empty(404),
        onSome: (files) => json(files)
      })
    })
  ),
  HttpRouter.add(
    "GET",
    "/view_metadata/:folder",
    Effect.gen(function* () {
      const { folder = "" } = yield* HttpRouter.params
      const filename = yield* queryParam("filename")
      // ComfyUI answers an empty 404 for each reason it has no metadata: no
      // file named, a file not named `.safetensors`, a folder or file it does
      // not have, or a header without `__metadata__`.
      if (Option.isNone(filename) || !String.endsWith(filename.value, ".safetensors")) {
        return empty(404)
      }
      const named = Option.getOrElse(Record.get(legacyFolders, folder), () => folder)
      const listed = Option.exists(Record.get(yield* models, named), (files) => Array.contains(files, filename.value))
      const metadata = Option.flatMap(Record.get(yield* metadataByFolder, named), (files) =>
        Record.get(files, filename.value)
      )
      return listed && Option.isSome(metadata) ? json(metadata.value) : empty(404)
    })
  ),
  HttpRouter.add(
    "GET",
    "/embeddings",
    Effect.map(embeddings, (names) => json(names))
  )
)

const templates = Effect.map(FakeState, ({ options }) => options.templates ?? gallery)

// A template's workflow, by its path in the gallery.
const templateAt = (path: string) =>
  Effect.map(templates, ({ workflows }) =>
    Option.match(Record.get(workflows, path), { onNone: () => json({}, 404), onSome: (workflow) => json(workflow) })
  )

/** The template gallery: its static files, and those of custom nodes. */
export const TemplateRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/templates/index.json",
    Effect.map(templates, ({ index }) => json(index))
  ),
  HttpRouter.add(
    "GET",
    "/templates/:file",
    Effect.flatMap(HttpRouter.params, ({ file = "" }) => templateAt(file))
  ),
  HttpRouter.add(
    "GET",
    "/api/workflow_templates",
    Effect.map(templates, ({ custom }) => json(custom))
  ),
  HttpRouter.add(
    "GET",
    "/api/workflow_templates/:module/:file",
    Effect.flatMap(HttpRouter.params, ({ file = "", module = "" }) => templateAt(`${module}/${file}`))
  )
)
