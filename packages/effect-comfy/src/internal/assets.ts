/**
 * ComfyUI's Assets API (`/api/assets` and `/api/tags`): its records of the
 * files it has, found by id, tag, name or hash.
 */
import { Array, Context, Effect, Layer, Option, Record, Schema, Stream, String } from "effect"
import { HttpBody, HttpClientRequest, type HttpClientResponse } from "effect/http"
import {
  AssetBlobNotFound,
  AssetFileMissing,
  AssetNotFound,
  AssetRefused,
  AssetsDisabled,
  type ComfyRequestError
} from "../ComfyError.ts"
import type {
  Asset,
  AssetHash,
  AssetId,
  AssetSortBy,
  AssetsPage,
  AssetTagsAdded,
  AssetTagsPage,
  AssetTagsRemoved,
  CreatedAsset,
  SortOrder,
  TagCount,
  TagSortBy
} from "../ComfySchema.ts"
import { byteStream } from "./files.ts"
import { ComfyHttp, decodeJson, drain, failedAnswer, keptText, requestError } from "./http.ts"
import * as Wire from "./wire.ts"

/** What every asset request can fail with, besides what it asks about not being there. */
export type AssetError = AssetsDisabled | AssetRefused | ComfyRequestError

/** Which assets to list, and how. */
export interface AssetsQuery {
  readonly tagsAll?: ReadonlyArray<string> | undefined
  readonly tagsAny?: ReadonlyArray<string> | undefined
  readonly tagsNone?: ReadonlyArray<string> | undefined
  readonly nameContains?: string | undefined
  readonly limit?: number | undefined
  readonly offset?: number | undefined
  readonly after?: string | undefined
  readonly sortBy?: AssetSortBy | undefined
  readonly sortOrder?: SortOrder | undefined
}

/** Which tags to list, and how. */
export interface TagsQuery {
  readonly prefix?: string | undefined
  readonly limit?: number | undefined
  readonly offset?: number | undefined
  readonly sortBy?: TagSortBy | undefined
  readonly includeUnused?: boolean | undefined
}

/** Which assets to count tags across (`GET /api/assets/tags/refine`). */
export interface RefineTagsQuery {
  readonly tagsAll?: ReadonlyArray<string> | undefined
  readonly tagsAny?: ReadonlyArray<string> | undefined
  readonly tagsNone?: ReadonlyArray<string> | undefined
  readonly nameContains?: string | undefined
  readonly limit?: number | undefined
}

interface Describing {
  readonly name?: string | undefined
  readonly userMetadata?: Readonly<Record<string, unknown>> | undefined
  readonly previewId?: AssetId | undefined
}

/** What to change of an asset; what is left out stays as it is. */
export interface AssetUpdate extends Describing {
  readonly id: AssetId
}

/** A file ComfyUI has, by its hash, to make an asset of. */
export interface AssetFromHash extends Describing {
  readonly hash: AssetHash
  readonly tags?: ReadonlyArray<string> | undefined
  readonly mimeType?: string | undefined
}

/** A file to send, and the asset to make of it. */
export interface AssetUpload extends Describing {
  readonly content: Uint8Array
  readonly filename: string
  readonly tags: ReadonlyArray<string>
  readonly hash?: AssetHash | undefined
  readonly mimeType?: string | undefined
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))
const decodeRefusal = Schema.decodeUnknownOption(Schema.fromJsonString(Wire.AssetRefusal))

const assetUrl = (id: AssetId): string => `/api/assets/${id}`

// ComfyUI takes a list of tags in one parameter, split at the commas.
const tagList = (tags: ReadonlyArray<string> | undefined): string | undefined =>
  tags === undefined || Array.isReadonlyArrayEmpty(tags) ? undefined : Array.join(tags, ",")

const describing = ({ name, previewId, userMetadata }: Describing) => ({
  name,
  user_metadata: userMetadata,
  preview_id: previewId
})

// An error by the `code` ComfyUI gives, when its `message` says it is that one.
type ByCode<E> = Readonly<Record<string, (message: string) => E | undefined>>

const notFound = (id: AssetId) => ({ ASSET_NOT_FOUND: () => new AssetNotFound({ id }) })

// A code of the 5xx answers that says what is wrong with ComfyUI for good.
const missingDependency = "DEPENDENCY_MISSING"

/** ComfyUI's assets. */
export class Assets extends Context.Service<
  Assets,
  {
    readonly list: (query: AssetsQuery) => Effect.Effect<AssetsPage, AssetError>
    readonly get: (id: AssetId) => Effect.Effect<Asset, AssetNotFound | AssetError>
    readonly content: (id: AssetId) => Effect.Effect<Uint8Array, AssetNotFound | AssetFileMissing | AssetError>
    /** Chunks as `Files.imageStream` cuts them; stopping the stream aborts the request. */
    readonly contentStream: (id: AssetId) => Stream.Stream<Uint8Array, AssetNotFound | AssetFileMissing | AssetError>
    readonly hasHash: (hash: AssetHash) => Effect.Effect<boolean, AssetError>
    readonly upload: (upload: AssetUpload) => Effect.Effect<CreatedAsset, AssetError>
    readonly fromHash: (options: AssetFromHash) => Effect.Effect<CreatedAsset, AssetBlobNotFound | AssetError>
    readonly update: (update: AssetUpdate) => Effect.Effect<Asset, AssetNotFound | AssetError>
    readonly remove: (id: AssetId) => Effect.Effect<void, AssetNotFound | AssetError>
    readonly tags: (query: TagsQuery) => Effect.Effect<AssetTagsPage, AssetError>
    readonly refineTags: (query: RefineTagsQuery) => Effect.Effect<ReadonlyArray<TagCount>, AssetError>
    readonly addTags: (
      id: AssetId,
      tags: ReadonlyArray<string>
    ) => Effect.Effect<AssetTagsAdded, AssetNotFound | AssetError>
    readonly removeTags: (
      id: AssetId,
      tags: ReadonlyArray<string>
    ) => Effect.Effect<AssetTagsRemoved, AssetNotFound | AssetError>
  }
>()("effect-comfy/internal/Assets") {}

/** Needs the server's REST API. */
export const layer: Layer.Layer<Assets, never, ComfyHttp> = Layer.effect(
  Assets,
  Effect.gen(function* () {
    const { raw } = yield* ComfyHttp

    // ComfyUI's asset routes say why they refuse a request in a body of their
    // own. An answer without one is not theirs: a ComfyUI older than the
    // Assets API, or a proxy.
    const refused = Effect.fnUntraced(function* <E>(
      response: HttpClientResponse.HttpClientResponse,
      byCode: ByCode<E>
    ): Effect.fn.Return<never, E | AssetError> {
      const { error, text } = yield* failedAnswer(response)
      const refusal = decodeRefusal(text)
      if (Option.isNone(refusal)) {
        return yield* error
      }
      const { code, message } = refusal.value.error
      if (code === "SERVICE_DISABLED") {
        return yield* new AssetsDisabled({ feature: "assets" })
      }
      if (code === "FEATURE_DISABLED") {
        return yield* new AssetsDisabled({ feature: "hashing" })
      }
      const known = Option.flatMapNullishOr(Record.get(byCode, code), (make) => make(message))
      if (Option.isSome(known)) {
        return yield* Effect.fail(known.value)
      }
      if (response.status >= 500 && code !== missingDependency) {
        return yield* error
      }
      return yield* new AssetRefused({ code, reason: yield* keptText(message) })
    })

    const send = <E = never>(
      request: HttpClientRequest.HttpClientRequest,
      byCode: ByCode<E> = {}
    ): Effect.Effect<HttpClientResponse.HttpClientResponse, E | AssetError> =>
      raw.execute(request).pipe(
        Effect.catch((error) => requestError(error)),
        Effect.filterOrElse(
          (response) => response.status >= 200 && response.status < 300,
          (response) => refused(response, byCode)
        )
      )

    const contentOf = (id: AssetId) =>
      send<AssetNotFound | AssetFileMissing>(HttpClientRequest.get(`${assetUrl(id)}/content`), {
        ...notFound(id),
        FILE_NOT_FOUND: () => new AssetFileMissing({ id })
      })

    const tags = ({ includeUnused, limit, offset, prefix, sortBy }: TagsQuery) =>
      send(
        HttpClientRequest.get("/api/tags", {
          urlParams: { prefix, limit, offset, order: sortBy, include_zero: includeUnused }
        })
      ).pipe(
        Effect.flatMap((response) => decodeJson(response, Wire.RawAssetTagsPage)),
        Effect.map((page) => Wire.toAssetTagsPage(page))
      )

    // A `HEAD` answer has no body, so one that failed does not say why; the
    // smallest request of the same API does.
    const hasHash = Effect.fnUntraced(function* (hash: AssetHash) {
      const response = yield* raw
        .execute(HttpClientRequest.head(`/api/assets/hash/${hash}`))
        .pipe(Effect.catch((error) => requestError(error)))
      if (response.status === 200) {
        return true
      }
      if (response.status === 404) {
        return false
      }
      const { error } = yield* failedAnswer(response)
      yield* tags({ limit: 1 })
      return yield* error
    })

    const upload = Effect.fnUntraced(function* (uploading: AssetUpload) {
      const { content, filename, hash, mimeType, name, previewId, userMetadata } = uploading
      const response = yield* send(
        HttpClientRequest.post("/api/assets", {
          body: HttpBody.formDataRecord({
            // As JSON: of any other text, ComfyUI splits a tag at its commas.
            tags: yield* Effect.orDie(encodeJson(uploading.tags)),
            name,
            user_metadata: userMetadata === undefined ? undefined : yield* Effect.orDie(encodeJson(userMetadata)),
            hash,
            mime_type: mimeType,
            preview_id: previewId,
            file: new File([content.slice()], filename)
          })
        })
      )
      return Wire.toCreatedAsset(yield* decodeJson(response, Wire.RawCreatedAsset))
    })

    const changeTags = (method: "POST" | "DELETE", id: AssetId, changed: ReadonlyArray<string>) =>
      send(
        HttpClientRequest.make(method)(`${assetUrl(id)}/tags`, { body: HttpBody.jsonUnsafe({ tags: changed }) }),
        notFound(id)
      )

    return Assets.of({
      list: (query) =>
        send(
          HttpClientRequest.get("/api/assets", {
            urlParams: {
              tags_all: tagList(query.tagsAll),
              tags_any: tagList(query.tagsAny),
              tags_none: tagList(query.tagsNone),
              name_contains: query.nameContains,
              limit: query.limit,
              offset: query.offset,
              after: query.after,
              sort: query.sortBy,
              order: query.sortOrder
            }
          })
        ).pipe(
          Effect.flatMap((response) => decodeJson(response, Wire.RawAssetsPage)),
          Effect.map((page) => Wire.toAssetsPage(page))
        ),
      get: (id) =>
        send(HttpClientRequest.get(assetUrl(id)), notFound(id)).pipe(
          Effect.flatMap((response) => decodeJson(response, Wire.RawAsset)),
          Effect.map((asset) => Wire.toAsset(asset))
        ),
      content: (id) =>
        contentOf(id).pipe(
          Effect.flatMap((response) =>
            response.arrayBuffer.pipe(Effect.catchTag("HttpClientError", (error) => requestError(error)))
          ),
          Effect.map((buffer) => new Uint8Array(buffer))
        ),
      contentStream: (id) => Stream.unwrap(Effect.map(contentOf(id), (response) => byteStream(response))),
      hasHash,
      upload,
      fromHash: ({ hash, mimeType, tags: given, ...described }) =>
        send(
          HttpClientRequest.post("/api/assets/from-hash", {
            body: HttpBody.jsonUnsafe({ hash, tags: given, mime_type: mimeType, ...describing(described) })
          }),
          { ASSET_NOT_FOUND: () => new AssetBlobNotFound({ hash }) }
        ).pipe(
          Effect.flatMap((response) => decodeJson(response, Wire.RawCreatedAsset)),
          Effect.map((asset) => Wire.toCreatedAsset(asset))
        ),
      update: ({ id, ...described }) =>
        send(HttpClientRequest.put(assetUrl(id), { body: HttpBody.jsonUnsafe(describing(described)) }), {
          // The same code for a preview that does not exist.
          ASSET_NOT_FOUND: (message) =>
            String.startsWith(message, "preview_id ") ? undefined : new AssetNotFound({ id })
        }).pipe(
          Effect.flatMap((response) => decodeJson(response, Wire.RawAsset)),
          Effect.map((asset) => Wire.toAsset(asset))
        ),
      remove: (id) =>
        Effect.flatMap(send(HttpClientRequest.delete(assetUrl(id)), notFound(id)), (response) => drain(response)),
      tags,
      refineTags: (query) =>
        send(
          HttpClientRequest.get("/api/assets/tags/refine", {
            urlParams: {
              tags_all: tagList(query.tagsAll),
              tags_any: tagList(query.tagsAny),
              tags_none: tagList(query.tagsNone),
              name_contains: query.nameContains,
              limit: query.limit
            }
          })
        ).pipe(
          Effect.flatMap((response) => decodeJson(response, Wire.RawTagHistogram)),
          Effect.map((histogram) => Wire.toRefinedTags(histogram))
        ),
      addTags: (id, added) =>
        changeTags("POST", id, added).pipe(
          Effect.flatMap((response) => decodeJson(response, Wire.RawTagsAdded)),
          Effect.map((changed) => Wire.toTagsAdded(changed))
        ),
      removeTags: (id, removed) =>
        changeTags("DELETE", id, removed).pipe(
          Effect.flatMap((response) => decodeJson(response, Wire.RawTagsRemoved)),
          Effect.map((changed) => Wire.toTagsRemoved(changed))
        )
    })
  })
)
