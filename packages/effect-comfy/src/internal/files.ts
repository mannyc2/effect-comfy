/**
 * The files ComfyUI keeps: images in its input and output folders, the
 * workflows a user saved, and the template gallery.
 */
import { Array, Context, Effect, Layer, Option, Predicate, Record, Schema, Stream, String } from "effect"
import { HttpBody, HttpClientRequest, type HttpClientResponse } from "effect/http"
import {
  filePath,
  type FolderType,
  type GalleryEntry,
  type GalleryName,
  type ImageChannel,
  ImageRef,
  ModelMetadata,
  type WorkflowEntry,
  type WorkflowPath
} from "../ComfySchema.ts"
import { ComfyRequestError, ModelMetadataNotFound, WorkflowExists, WorkflowNotFound } from "../ComfyError.ts"
import type * as EditorWorkflow from "../workflow/EditorWorkflow.ts"
import { ComfyHttp, decodeJson, errorByStatus, errorStatus, isNotFound, pathPart, requestError } from "./http.ts"
import * as Wire from "./wire.ts"

/** A file to fetch from ComfyUI's `/view` endpoint, as stored or as one `channel`. */
export interface ImageRequest extends ImageRef {
  readonly channel?: ImageChannel | undefined
}

/** A file to store in one of ComfyUI's folders. */
export interface Uploading {
  readonly image: Uint8Array
  readonly filename: string
  readonly subfolder?: string | undefined
  readonly type?: FolderType | undefined
  readonly overwrite?: boolean | undefined
}

/** A mask image to upload against an existing image on ComfyUI (`POST /api/upload/mask`). */
export interface UploadingMask extends Uploading {
  readonly originalRef: ImageRef
}

/**
 * How a run stores the files uploaded with it: `upload` sends one. As it is,
 * unless a pool, which has other servers to keep its name free on, gives it
 * another.
 */
export const StoreUpload = Context.Reference<
  (
    uploading: Uploading,
    upload: (uploading: Uploading) => Effect.Effect<ImageRef, ComfyRequestError>
  ) => Effect.Effect<ImageRef, ComfyRequestError>
>("effect-comfy/internal/StoreUpload", {
  defaultValue: () => (uploading, upload) => upload(uploading)
})

/**
 * `file` with the folder that its name holds (`masks/cat.png`) moved to its
 * `subfolder`. ComfyUI stores an upload under the whole name, in a folder that
 * must exist, and answers with it, but reads a file by what follows the last
 * `/` alone: another file, or none.
 */
export const splitName = <File extends { readonly filename: string; readonly subfolder?: string | undefined }>(
  file: File
): File =>
  Option.match(String.lastIndexOf(file.filename, "/"), {
    onNone: () => file,
    onSome: (end) => {
      const folder = String.slice(file.filename, 0, end)
      return {
        ...file,
        filename: String.slice(file.filename, end + 1),
        subfolder:
          Predicate.isUndefined(file.subfolder) || file.subfolder === "" ? folder : `${file.subfolder}/${folder}`
      }
    }
  })

const encodeImageRefJson = Schema.encodeEffect(Schema.fromJsonString(ImageRef))

const Names = Schema.Array(Schema.String)

// ComfyUI's `folder_paths.map_legacy`: `/view_metadata` finds a file under
// these old folder names, which `/models/{folder}` does not list.
const legacyModelFolders: Readonly<Record<string, string>> = { unet: "diffusion_models", clip: "text_encoders" }

// A Windows ComfyUI lists `styles\ink.safetensors` for the file a request
// names `styles/ink.safetensors`.
const sameModelPath = (listed: string, requested: string): boolean =>
  String.replaceAll(listed, "\\", "/") === String.replaceAll(requested, "\\", "/")

/** The most bytes one chunk of `imageStream` holds. */
export const maxChunkBytes = 64 * 1024

// A transport may hand over a megabyte at once; cut, each piece is one small
// message through a host, which it holds until the caller has taken it.
const pieces = (bytes: Uint8Array): ReadonlyArray<Uint8Array> =>
  bytes.length <= maxChunkBytes
    ? [bytes]
    : Array.makeBy(Math.ceil(bytes.length / maxChunkBytes), (index) =>
        bytes.subarray(index * maxChunkBytes, (index + 1) * maxChunkBytes)
      )

/**
 * An answer's bytes in chunks of at most `maxChunkBytes`. The response's own
 * stream aborts the request when it ends or is interrupted, so a caller that
 * stops reading frees the connection.
 */
export const byteStream = (
  response: HttpClientResponse.HttpClientResponse
): Stream.Stream<Uint8Array, ComfyRequestError> =>
  response.stream.pipe(
    Stream.catch((error) => Stream.fromEffect(requestError(error))),
    Stream.map((bytes) => pieces(bytes)),
    Stream.flattenIterable,
    Stream.rechunk(1)
  )

const isRequestError = Schema.is(ComfyRequestError)

const noTemplate = "ComfyUI's template gallery has no workflow named"

/** Whether `error` is the 404 of a gallery template's own file, and not one of another request of its run. */
export const isTemplateMiss = (error: ComfyRequestError): boolean =>
  isNotFound(error) && String.startsWith(error.message, noTemplate)

/** What was `asked` about the `original` of a mask: its 404 names the file. */
export const orNoOriginal = <A, E>(asked: Effect.Effect<A, E | ComfyRequestError>, original: ImageRef) =>
  Effect.mapError(asked, (error) =>
    isRequestError(error) && isNotFound(error)
      ? errorStatus(404, `ComfyUI does not have ${filePath(original)}, the picture of the mask`, { body: error.body })
      : error
  )

/** ComfyUI's files. */
export class Files extends Context.Service<
  Files,
  {
    readonly image: (ref: ImageRequest) => Effect.Effect<Uint8Array, ComfyRequestError>
    /** Chunks of at most `maxChunkBytes`; stopping the stream aborts the request. */
    readonly imageStream: (ref: ImageRequest) => Stream.Stream<Uint8Array, ComfyRequestError>
    readonly upload: (uploading: Uploading) => Effect.Effect<ImageRef, ComfyRequestError>
    readonly uploadMask: (uploading: UploadingMask) => Effect.Effect<ImageRef, ComfyRequestError>
    readonly listWorkflows: Effect.Effect<ReadonlyArray<WorkflowEntry>, ComfyRequestError>
    readonly readWorkflow: <S extends Schema.Codec<unknown, unknown>>(
      path: WorkflowPath,
      schema: S
    ) => Effect.Effect<S["Type"], WorkflowNotFound | ComfyRequestError>
    readonly saveWorkflow: (saving: {
      readonly path: WorkflowPath
      readonly workflow: EditorWorkflow.EditorWorkflow
      readonly overwrite?: boolean | undefined
    }) => Effect.Effect<WorkflowEntry, WorkflowExists | ComfyRequestError>
    readonly moveWorkflow: (moving: {
      readonly from: WorkflowPath
      readonly to: WorkflowPath
      readonly overwrite?: boolean | undefined
    }) => Effect.Effect<WorkflowEntry, WorkflowNotFound | WorkflowExists | ComfyRequestError>
    readonly deleteWorkflow: (path: WorkflowPath) => Effect.Effect<void, WorkflowNotFound | ComfyRequestError>
    readonly modelMetadata: (model: {
      readonly folder: string
      readonly filename: string
    }) => Effect.Effect<ModelMetadata, ModelMetadataNotFound | ComfyRequestError>
    readonly listGallery: Effect.Effect<ReadonlyArray<GalleryEntry>, ComfyRequestError>
    readonly readGallery: (
      name: GalleryName,
      module: GalleryName | undefined
    ) => Effect.Effect<unknown, ComfyRequestError>
  }
>()("effect-comfy/internal/Files") {}

/** Needs the server's REST API. */
export const layer: Layer.Layer<Files, never, ComfyHttp> = Layer.effect(
  Files,
  Effect.gen(function* () {
    const { client, getJson, send } = yield* ComfyHttp

    const view = (ref: ImageRequest) => {
      const { channel, filename, subfolder, type } = splitName(ref)
      return client.get("/api/view", {
        urlParams: { filename, subfolder, type, ...(channel === undefined ? {} : { channel }) }
      })
    }

    const image = (ref: ImageRequest) =>
      view(ref).pipe(
        Effect.flatMap((response) => response.arrayBuffer.pipe(Effect.catch((error) => requestError(error)))),
        Effect.map((buffer) => new Uint8Array(buffer))
      )

    const imageStream = (ref: ImageRequest) => Stream.unwrap(Effect.map(view(ref), (response) => byteStream(response)))

    const store = (path: string, uploading: Uploading, originalRef?: string) => {
      const { filename, overwrite, subfolder, type } = splitName(uploading)
      return client
        .post(path, {
          body: HttpBody.formDataRecord({
            image: new File([uploading.image.slice()], filename),
            original_ref: originalRef,
            type: type ?? "input",
            subfolder,
            overwrite
          })
        })
        .pipe(Effect.flatMap((response) => decodeJson(response, Wire.Uploaded)))
    }

    const upload = (uploading: Uploading) => store("/api/upload/image", uploading)

    // Without the original, ComfyUI stores nothing and answers as if it had.
    const uploadMask = (uploading: UploadingMask) =>
      orNoOriginal(Stream.runHead(imageStream(uploading.originalRef)), uploading.originalRef).pipe(
        Effect.andThen(Effect.orDie(encodeImageRefJson(uploading.originalRef))),
        Effect.flatMap((originalRef) => store("/api/upload/mask", uploading, originalRef))
      )

    const listWorkflows = getJson("/api/v2/userdata", Schema.Array(Wire.RawUserFile), { path: "workflows" }).pipe(
      Effect.map((files) => Array.filterMap(files, (file) => Wire.toWorkflowEntry(file))),
      // ComfyUI answers 404 while the user has no workflows folder.
      Effect.catchIf(
        (error) => isNotFound(error),
        () => Effect.succeed([])
      )
    )

    const readWorkflow = <S extends Schema.Codec<unknown, unknown>>(path: WorkflowPath, schema: S) =>
      getJson(Wire.workflowUrl(path), schema).pipe(
        Effect.catchTag("ComfyRequestError", (error) =>
          errorByStatus(error, { 404: () => new WorkflowNotFound({ path }) })
        )
      )

    const saveWorkflow = (saving: {
      readonly path: WorkflowPath
      readonly workflow: EditorWorkflow.EditorWorkflow
      readonly overwrite?: boolean | undefined
    }) =>
      client
        .post(Wire.workflowUrl(saving.path), {
          urlParams: Wire.writeParams(saving.overwrite),
          body: HttpBody.jsonUnsafe(saving.workflow)
        })
        .pipe(
          Effect.flatMap((response) => decodeJson(response, Wire.RawFileInfo)),
          Effect.map((info) => Wire.savedEntry(info, saving.path)),
          Effect.catchTag("ComfyRequestError", (error) =>
            errorByStatus(error, { 409: () => new WorkflowExists({ path: saving.path }) })
          )
        )

    const moveWorkflow = (moving: {
      readonly from: WorkflowPath
      readonly to: WorkflowPath
      readonly overwrite?: boolean | undefined
    }) =>
      client.post(Wire.moveUrl(moving.from, moving.to), { urlParams: Wire.writeParams(moving.overwrite) }).pipe(
        Effect.flatMap((response) => decodeJson(response, Wire.RawFileInfo)),
        Effect.map((info) => Wire.savedEntry(info, moving.to)),
        Effect.catchTag("ComfyRequestError", (error) =>
          errorByStatus<WorkflowNotFound | WorkflowExists>(error, {
            404: () => new WorkflowNotFound({ path: moving.from }),
            409: () => new WorkflowExists({ path: moving.to })
          })
        )
      )

    const deleteWorkflow = (path: WorkflowPath) =>
      send(HttpClientRequest.delete(Wire.workflowUrl(path))).pipe(
        Effect.catchTag("ComfyRequestError", (error) =>
          errorByStatus(error, { 404: () => new WorkflowNotFound({ path }) })
        )
      )

    // ComfyUI answers 404 for every reason it has no metadata, so the
    // folder's listing tells which: no folder, no file, or a file without it.
    const missingModelPart = (folder: string, filename: string) =>
      getJson(
        `/api/models/${pathPart(Option.getOrElse(Record.get(legacyModelFolders, folder), () => folder))}`,
        Names
      ).pipe(
        Effect.map((files): ModelMetadataNotFound["missing"] =>
          Array.some(files, (file) => sameModelPath(file, filename)) ? "metadata" : "file"
        ),
        Effect.catchIf(
          (error) => isNotFound(error),
          () => Effect.succeed<ModelMetadataNotFound["missing"]>("folder")
        )
      )

    const modelMetadata = ({ filename, folder }: { readonly folder: string; readonly filename: string }) =>
      getJson(`/api/view_metadata/${pathPart(folder)}`, ModelMetadata, { filename }).pipe(
        Effect.catchIf(
          (error) => isNotFound(error),
          () =>
            Effect.flatMap(missingModelPart(folder, filename), (missing) =>
              Effect.fail(new ModelMetadataNotFound({ folder, filename, missing }))
            )
        )
      )

    // Servers without the templates package have neither list.
    const galleryIndex = getJson("/templates/index.json", Wire.RawGalleryIndex).pipe(
      Effect.catchIf(
        (error) => isNotFound(error),
        () => Effect.succeed([])
      )
    )
    const customTemplates = getJson("/api/workflow_templates", Wire.RawCustomTemplates).pipe(
      Effect.catchIf(
        (error) => isNotFound(error),
        () => Effect.succeed({})
      )
    )
    const listGallery = Effect.zipWith(
      galleryIndex,
      customTemplates,
      (index, custom) => Wire.toGalleryEntries(index, custom),
      { concurrent: true }
    )

    const readGallery = (name: GalleryName, module: GalleryName | undefined) =>
      getJson(Wire.galleryUrl(name, module), Schema.Unknown).pipe(
        Effect.catchTag("ComfyRequestError", (error) =>
          errorByStatus(error, {
            404: () =>
              errorStatus(404, `${noTemplate} "${name}"${module === undefined ? "" : ` from ${module}`}`, {
                body: error.body
              })
          })
        )
      )

    return Files.of({
      image,
      imageStream,
      upload,
      uploadMask,
      listWorkflows,
      readWorkflow,
      saveWorkflow,
      moveWorkflow,
      deleteWorkflow,
      modelMetadata,
      listGallery,
      readGallery
    })
  })
)
