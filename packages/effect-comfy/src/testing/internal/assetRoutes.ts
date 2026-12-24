/**
 * The fake's Assets API: the routes of ComfyUI 0.48.0's
 * `app/assets/api/routes.py`, over the assets `assetStore.ts` keeps, and the
 * assets ComfyUI makes of what `/upload/image` and a run write.
 */
import {
  Array,
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Record,
  Ref,
  Result,
  Schema,
  SchemaTransformation,
  String
} from "effect"
import { Headers, HttpRouter, HttpServerRequest, HttpServerResponse, Multipart, UrlParams } from "effect/http"
import * as ComfySchema from "../../ComfySchema.ts"
import { NullAsMissing } from "../../internal/nullAsMissing.ts"
import { empty, guessType, json, multipartParts, queryParam, requestJson, servedType } from "./answers.ts"
import * as AssetStore from "./assetStore.ts"
import { blake3 } from "./blake3.ts"
import { inputFolder, modelsFolder, outputFolder, pathOf, refOf, refPath } from "./folders.ts"
import * as Python from "./python.ts"

const { invalidBody, Refusal } = AssetStore
type Refusal = AssetStore.Refusal

/** What the Assets API works on: its own store, and the fake's files. */
export class FakeAssets extends Context.Service<
  FakeAssets,
  {
    /** Whether ComfyUI runs with `--enable-assets`. */
    readonly enabled: boolean
    /** Whether ComfyUI runs with `--enable-asset-hashing`. */
    readonly hashing: boolean
    /** The model folders an upload can go to. */
    readonly modelFolders: ReadonlyArray<string>
    readonly store: Ref.Ref<AssetStore.Store>
    /** The files in ComfyUI's folders, by path. */
    readonly files: Ref.Ref<Readonly<Record<string, Uint8Array>>>
    /** The paths of the files uploads wrote. */
    readonly uploaded: Ref.Ref<ReadonlyArray<string>>
    /** The JSON bodies POSTed, and the multipart ones, for a test to read. */
    readonly posts: Ref.Ref<ReadonlyArray<{ readonly path: string; readonly body: unknown }>>
    readonly uploadBodies: Ref.Ref<ReadonlyArray<string>>
  }
>()("effect-comfy/testing/internal/FakeAssets") {}

type Shape = FakeAssets["Service"]

/** Notes a file an upload wrote. */
export const noteUpload = (uploaded: Ref.Ref<ReadonlyArray<string>>, path: string) =>
  Ref.update(uploaded, (paths) => (Array.contains(paths, path) ? paths : [...paths, path]))

const microseconds = Effect.map(Clock.currentTimeMillis, (millis) => millis * 1000)

const change = Effect.fnUntraced(function* <A>(
  assets: Shape,
  how: (store: AssetStore.Store, now: number) => AssetStore.Changed<A>
) {
  const now = yield* microseconds
  return yield* Effect.fromResult(yield* Ref.modify(assets.store, (store) => how(store, now)))
})

const contentAt = (path: string, bytes: Uint8Array, hashed: boolean): AssetStore.Content => ({
  path,
  size: bytes.length,
  digest: blake3(bytes),
  hashed
})

// -----------------------------------------------------------------------------
// Assets ComfyUI makes itself
// -----------------------------------------------------------------------------

const knownSubfolders = ["3d", "pasted", "painter", "threed", "webcam"]

// The tags ComfyUI gives a file for where it is.
const tagsOfPath = (path: string): ReadonlyArray<string> =>
  Option.match(refOf(path), {
    onNone: () => [],
    onSome: ({ subfolder, type }) =>
      type === "input" && Array.contains(knownSubfolders, subfolder) ? [type, subfolder] : [type]
  })

/**
 * The asset ComfyUI makes of a file `/upload/image` or `/upload/mask` wrote,
 * or found there with the same bytes, as the `asset` of its answer: none
 * without `--enable-assets`.
 */
export const registerUpload = Effect.fnUntraced(function* (
  assets: Shape,
  { path, subfolder, type }: { readonly path: string; readonly subfolder: string; readonly type: string }
) {
  const bytes = Record.get(yield* Ref.get(assets.files), path)
  if (!assets.enabled || Option.isNone(bytes)) {
    return Option.none()
  }
  const id = yield* Python.uuid4
  const name = Python.basename(path)
  const asset = yield* Effect.orDie(
    change(assets, (store, now) =>
      AssetStore.create(store, now, contentAt(path, bytes.value, true), {
        id,
        name,
        tags: Array.dedupe([
          ...tagsOfPath(path),
          type === "output" ? type : "input",
          ...(Array.contains(knownSubfolders, subfolder) ? [subfolder] : []),
          "uploaded"
        ]),
        userMetadata: {},
        mimeType: Option.getOrElse(guessType(name), () => "application/octet-stream"),
        previewId: undefined,
        promptId: undefined
      })
    )
  )
  const { hash, mime_type, preview_url, size, tags } = AssetStore.toJson(yield* Ref.get(assets.store), asset)
  return Option.some({ id, name, asset_hash: hash, size, mime_type, tags, preview_url })
})

const decodeSaved = Schema.decodeUnknownOption(
  Schema.Struct({ filename: Schema.String, subfolder: NullAsMissing(Schema.String), type: ComfySchema.FolderType })
)
const decodeEntry = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

/**
 * The output of a node as ComfyUI sends and keeps it: with an asset made of
 * each file it names, whose `id` goes into the file's entry. ComfyUI hashes
 * these files in the background, once a prompt is over and only with
 * `--enable-asset-hashing`; the fake hashes them at once.
 *
 * ComfyUI takes a file a node wrote for a new one, whatever its bytes. The
 * fake's nodes name files they do not write again, so a file with the same
 * bytes is the same file here, and earlier assets of it stay as they are.
 */
export const registerOutput = Effect.fnUntraced(function* (
  assets: Shape,
  output: ComfySchema.NodeOutput,
  promptId: string
): Effect.fn.Return<ComfySchema.NodeOutput> {
  if (!assets.enabled) {
    return output
  }
  const register = Effect.fnUntraced(function* (entry: unknown) {
    const path = Option.flatMap(decodeSaved(entry), ({ filename, subfolder = "", type }) =>
      refPath({ filename, subfolder, type })
    )
    const files = yield* Ref.get(assets.files)
    const bytes = Option.flatMap(path, (found) => Record.get(files, found))
    const fields = decodeEntry(entry)
    if (Option.isNone(path) || Option.isNone(bytes) || Option.isNone(fields)) {
      return entry
    }
    const id = yield* Python.uuid4
    const name = Python.basename(path.value)
    const tags = tagsOfPath(path.value)
    // ComfyUI never hashes what is in the temp folder.
    const hashed = assets.hashing && !Array.contains(tags, "temp")
    yield* Effect.orDie(
      change(assets, (store, now) =>
        AssetStore.create(store, now, contentAt(path.value, bytes.value, hashed), {
          id,
          name,
          tags,
          userMetadata: {},
          mimeType: Option.getOrUndefined(guessType(name)),
          previewId: undefined,
          promptId
        })
      )
    )
    return { ...fields.value, id }
  })
  return yield* Effect.all(
    Record.map(output, (value) =>
      Array.isArray(value) ? Effect.forEach(value, (entry) => register(entry)) : Effect.succeed(value)
    )
  )
})

// The type ComfyUI serves an asset's file with: the asset's own, else what its
// name says, else what its file's name does.
const typeOf = (path: string, asset: Option.Option<AssetStore.Asset>): Option.Option<string> =>
  Option.firstSomeOf([
    Option.flatMap(asset, ({ mimeType }) => Option.fromUndefinedOr(mimeType)),
    Option.flatMap(asset, ({ name }) => guessType(name)),
    guessType(Python.basename(path))
  ])

/** The file a `blake3:` name stands for in `GET /view`, with the name and type of its newest asset. */
export const viewHash = Effect.fnUntraced(function* (assets: Shape, name: string) {
  const store = yield* Ref.get(assets.store)
  const content = assets.enabled ? AssetStore.byHash(store, String.toLowerCase(name)) : Option.none()
  const files = yield* Ref.get(assets.files)
  return yield* Effect.transposeOption(
    Option.map(
      Option.flatMap(content, ({ path }) => Option.map(Record.get(files, path), (bytes) => ({ path, bytes }))),
      Effect.fnUntraced(function* ({ bytes, path }) {
        const of = AssetStore.assetsAt(store, path)
        const now = yield* microseconds
        yield* Ref.update(assets.store, (current) =>
          AssetStore.read(
            current,
            now,
            Array.map(of, (asset) => asset.id)
          )
        )
        return { bytes, contentType: servedType(typeOf(path, Array.last(of))) }
      })
    )
  )
})

// -----------------------------------------------------------------------------
// Reading requests
// -----------------------------------------------------------------------------

const invalidQuery = (message: string) => new Refusal({ status: 400, code: "INVALID_QUERY", message })

const reservedPreview = new Refusal({
  status: 400,
  code: "SYSTEM_TAG_FORBIDDEN",
  message: "Tag 'preview' is reserved"
})

const hashingDisabled = new Refusal({ status: 400, code: "FEATURE_DISABLED", message: "Asset hashing is disabled." })

const normalized = (tags: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.dedupe(
    Array.filter(
      Array.map(tags, (tag) => String.trim(tag)),
      (tag) => tag !== ""
    )
  )

const splitTags = (text: string): ReadonlyArray<string> => String.split(text, ",")

const queryParams = Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
  Option.match(HttpServerRequest.toURL(request), {
    onNone: () => UrlParams.empty,
    onSome: (url) => UrlParams.fromInput(url.searchParams)
  })
)

const intBetween = (
  params: UrlParams.UrlParams,
  name: string,
  { max, min, or }: { readonly min: number; readonly max: number; readonly or: number }
): Result.Result<number, Refusal> =>
  Option.match(UrlParams.getFirst(params, name), {
    onNone: () => Result.succeed(or),
    onSome: (text) =>
      Result.fromOption(
        Option.filter(Python.int(text), (value) => value >= min && value <= max),
        () => invalidQuery("Validation failed.")
      )
  })

const oneOf = <A extends string>(
  params: UrlParams.UrlParams,
  name: string,
  schema: Schema.Codec<A>,
  or: A
): Result.Result<A, Refusal> =>
  Option.match(UrlParams.getFirst(params, name), {
    onNone: () => Result.succeed(or),
    onSome: (text) =>
      Result.mapError(Schema.decodeUnknownResult(schema)(text), () => invalidQuery("Validation failed."))
  })

const mostFilterTags = 100

const invalidFilter = (message: string) => new Refusal({ status: 400, code: "INVALID_TAG_FILTER", message })

// The names in `tags_all` and its like. ComfyUI takes the older `include_tags`
// and `exclude_tags` too, which the fake does not read.
const filterTags = (params: UrlParams.UrlParams, name: string): Result.Result<ReadonlyArray<string>, Refusal> => {
  const tags = normalized(Array.flatMap(UrlParams.getAll(params, name), (text) => splitTags(text)))
  return tags.length > mostFilterTags
    ? Result.fail(invalidFilter(`'${name}' lists ${tags.length} tags; the maximum is ${mostFilterTags}.`))
    : Result.succeed(tags)
}

// The query of a route that filters assets, which ComfyUI refuses for this
// parameter before it reads any other. It then checks the plain ones
// (`INVALID_QUERY`), and the tags of `assetFilter` last.
const filteringParams = Effect.filterOrFail(
  queryParams,
  (params) => Option.isNone(UrlParams.getFirst(params, "metadata_filter")),
  () => new Refusal({ status: 400, code: "UNSUPPORTED_PARAM", message: "metadata_filter is no longer supported" })
)

const assetFilter = Effect.fnUntraced(function* (
  params: UrlParams.UrlParams
): Effect.fn.Return<AssetStore.AssetFilter, Refusal> {
  const tagsAll = yield* Effect.fromResult(filterTags(params, "tags_all"))
  const tagsAny = yield* Effect.fromResult(filterTags(params, "tags_any"))
  const tagsNone = yield* Effect.fromResult(filterTags(params, "tags_none"))
  const conflicting = Array.sort(Array.intersection(tagsAll, tagsNone), Python.strOrder)
  if (Array.isReadonlyArrayNonEmpty(conflicting)) {
    const named = Array.join(
      Array.map(conflicting, (tag) => Python.repr(tag)),
      ", "
    )
    return yield* invalidFilter(`Query can never match: ${named} required by 'tags_all' but rejected by 'tags_none'.`)
  }
  return {
    tagsAll,
    tagsAny,
    tagsNone,
    nameContains: Option.getOrElse(UrlParams.getFirst(params, "name_contains"), () => "")
  }
})

const listPage = Effect.fnUntraced(function* (): Effect.fn.Return<
  AssetStore.Page,
  Refusal,
  HttpServerRequest.HttpServerRequest
> {
  const params = yield* filteringParams
  const limit = yield* Effect.fromResult(intBetween(params, "limit", { min: 1, max: 500, or: 20 }))
  const offset = yield* Effect.fromResult(intBetween(params, "offset", { min: 0, max: Number.MAX_SAFE_INTEGER, or: 0 }))
  const sort = yield* Effect.fromResult(oneOf(params, "sort", ComfySchema.AssetSortBy, "created_at"))
  const order = yield* Effect.fromResult(oneOf(params, "order", ComfySchema.SortOrder, "desc"))
  return {
    ...(yield* assetFilter(params)),
    limit,
    offset,
    after: UrlParams.getFirst(params, "after"),
    sort,
    order
  }
})

const refineTagsQuery = Effect.fnUntraced(function* (): Effect.fn.Return<
  AssetStore.RefineTagsQuery,
  Refusal,
  HttpServerRequest.HttpServerRequest
> {
  const params = yield* filteringParams
  const limit = yield* Effect.fromResult(intBetween(params, "limit", { min: 1, max: 1000, or: 100 }))
  return { ...(yield* assetFilter(params)), limit }
})

const tagsPage = Effect.fnUntraced(
  function* (): Effect.fn.Return<AssetStore.TagsPage, Refusal, HttpServerRequest.HttpServerRequest> {
    const params = yield* queryParams
    const prefix = Option.map(UrlParams.getFirst(params, "prefix"), (text) => String.trim(text))
    if (Option.exists(prefix, (text) => text === "" || text.length > 256)) {
      return yield* invalidQuery("prefix should have 1 to 256 characters")
    }
    return {
      prefix: Option.getOrElse(prefix, () => ""),
      limit: yield* Effect.fromResult(intBetween(params, "limit", { min: 1, max: 1000, or: 100 })),
      offset: yield* Effect.fromResult(intBetween(params, "offset", { min: 0, max: 10_000_000, or: 0 })),
      order: yield* Effect.fromResult(oneOf(params, "order", ComfySchema.TagSortBy, "count_desc")),
      includeZero:
        (yield* Effect.fromResult(oneOf(params, "include_zero", Schema.Literals(["true", "false"]), "true"))) === "true"
    }
  },
  Effect.mapError(() => invalidQuery("Invalid query parameters"))
)

const Metadata = Schema.Record(Schema.String, Schema.Unknown)

const UpdateBody = Schema.Struct({
  name: NullAsMissing(Schema.String),
  user_metadata: NullAsMissing(Metadata),
  preview_id: NullAsMissing(Schema.String)
})

// `validate_blake3_hash`, which takes a hash in capitals too.
const SentHash = Schema.String.pipe(
  Schema.decode(SchemaTransformation.toLowerCase()),
  Schema.decodeTo(ComfySchema.AssetHash)
)

const FromHashBody = Schema.Struct({
  hash: SentHash,
  name: NullAsMissing(Schema.String),
  tags: NullAsMissing(Schema.Array(Schema.String)),
  user_metadata: Schema.optional(Metadata),
  mime_type: NullAsMissing(Schema.String),
  preview_id: NullAsMissing(Schema.String)
})

const TagsBody = Schema.Struct({ tags: Schema.NonEmptyArray(Schema.String) })

const sentJson = Effect.mapError(
  requestJson,
  () => new Refusal({ status: 400, code: "INVALID_JSON", message: "Request body must be valid JSON." })
)

const reading = <A>(schema: Schema.Decoder<A>, body: unknown, message: string): Effect.Effect<A, Refusal> =>
  Effect.mapError(Schema.decodeUnknownEffect(schema)(body), () => invalidBody(message))

const postedJson = (assets: Shape, path: string) =>
  Effect.tap(sentJson, (body) => Ref.update(assets.posts, (posts) => [...posts, { path, body }]))

const decodeTagList = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)))
const decodeMetadata = Schema.decodeUnknownOption(Schema.fromJsonString(Metadata))
const decodeSentHash = Schema.decodeUnknownOption(SentHash)

// A multipart upload, checked as `parse_multipart_upload` and
// `UploadAssetSpec` check it.
const uploadSpec = Effect.fnUntraced(function* (assets: Shape) {
  const request = yield* HttpServerRequest.HttpServerRequest
  const type = Option.getOrElse(Headers.get(request.headers, "content-type"), () => "")
  if (!String.startsWith(String.toLowerCase(type), "multipart/")) {
    return yield* new Refusal({
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Use multipart/form-data for uploads."
    })
  }
  const raw = new Uint8Array(yield* Effect.orDie(request.arrayBuffer))
  yield* Ref.update(assets.uploadBodies, (all) => [...all, new TextDecoder().decode(raw)])
  const parts = yield* Effect.orDie(multipartParts(raw, request.headers))
  const texts = (name: string): ReadonlyArray<string> =>
    Array.filterMap(parts, ({ part }) =>
      Multipart.isField(part) && part.key === name ? Result.succeed(part.value) : Result.failVoid
    )
  const text = (name: string): Option.Option<string> =>
    Option.filter(
      Option.map(Array.last(texts(name)), (value) => String.trim(value)),
      (value) => value !== ""
    )
  const files = Array.filterMap(parts, ({ content, part }) =>
    Multipart.isFile(part) && part.key === "file" ? Result.succeed({ name: part.name, content }) : Result.failVoid
  )

  if (Array.isReadonlyArrayNonEmpty(texts("id"))) {
    return yield* new Refusal({
      status: 400,
      code: "UNSUPPORTED_FIELD",
      message: "Client-provided 'id' is not supported. Asset IDs are assigned by the server."
    })
  }
  if (files.length > 1) {
    return yield* new Refusal({
      status: 400,
      code: "UNSUPPORTED_FIELD",
      message: "Multiple 'file' parts are not supported."
    })
  }
  const sentHash = text("hash")
  const hash = Option.flatMap(sentHash, (value) => decodeSentHash(value))
  if (Option.isSome(sentHash) && Option.isNone(hash)) {
    return yield* new Refusal({ status: 400, code: "INVALID_HASH", message: "hash must be like 'blake3:<hex>'" })
  }
  const store = yield* Ref.get(assets.store)
  const file = Array.head(files)
  if (Option.isNone(Option.flatMap(hash, (value) => AssetStore.byHash(store, value)))) {
    if (Option.isNone(file)) {
      return yield* new Refusal({
        status: 400,
        code: "MISSING_FILE",
        message: "Form must include a 'file' part or a known 'hash'."
      })
    }
    if (file.value.content.length === 0) {
      return yield* new Refusal({ status: 400, code: "EMPTY_UPLOAD", message: "Uploaded file is empty." })
    }
  }

  const name = text("name")
  if (Option.exists(name, (value) => value.length > 512)) {
    return yield* invalidBody("Validation failed: name should have at most 512 characters")
  }
  const metadata = Option.match(text("user_metadata"), {
    onNone: () => Option.some({}),
    onSome: (value) => decodeMetadata(value)
  })
  if (Option.isNone(metadata)) {
    return yield* invalidBody("Validation failed: user_metadata must be a JSON object")
  }
  const tags = normalized(
    Array.flatMap(texts("tags"), (value) => Option.getOrElse(decodeTagList(value), () => splitTags(value)))
  )
  if (Array.contains(tags, "preview")) {
    return yield* reservedPreview
  }
  return {
    file,
    hash,
    name,
    tags,
    userMetadata: metadata.value,
    mimeType: Option.getOrUndefined(text("mime_type")),
    previewId: Option.getOrUndefined(text("preview_id"))
  }
})

// -----------------------------------------------------------------------------
// The routes
// -----------------------------------------------------------------------------

const refused = ({ code, message, status }: Refusal) => json({ error: { code, message, details: {} } }, status)

const disabled = refused(
  new Refusal({
    status: 503,
    code: "SERVICE_DISABLED",
    message:
      "Assets system is disabled. Start the server with --enable-assets, and without --disable-assets, to use this feature."
  })
)

const answer = <E, R>(
  handle: (assets: Shape) => Effect.Effect<HttpServerResponse.HttpServerResponse, E | Refusal, R>
) =>
  Effect.gen(function* () {
    const assets = yield* FakeAssets
    return assets.enabled ? yield* handle(assets) : disabled
  }).pipe(
    Effect.catchIf(
      (error) => error instanceof Refusal,
      (refusal) => Effect.succeed(refused(refusal))
    )
  )

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu

// A route of one asset. For an id that is no UUID, ComfyUI has no such route.
const assetRoute = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  suffix: "" | "/content" | "/tags",
  handle: (
    assets: Shape,
    id: string
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, Refusal, HttpServerRequest.HttpServerRequest>
) =>
  HttpRouter.add(
    method,
    `/api/assets/:id${suffix}`,
    Effect.flatMap(HttpRouter.params, ({ id = "" }) =>
      uuid.test(id) ? answer((assets) => handle(assets, String.toLowerCase(id))) : Effect.succeed(empty(404))
    )
  )

// The name an asset is given: the last part of a path, as Python's `basename` has it.
const recordName = (name: string, or: string): string => {
  const base = Python.basename(String.trim(name))
  return base === "" ? or : base
}

const created = (assets: Shape, asset: AssetStore.Asset) =>
  Effect.map(Ref.get(assets.store), (store) => json({ ...AssetStore.toJson(store, asset), created_new: true }, 201))

interface FromHash {
  readonly hash: ComfySchema.AssetHash
  readonly name: string | undefined
  readonly tags: ReadonlyArray<string>
  readonly userMetadata: Readonly<Record<string, unknown>>
  readonly mimeType: string | undefined
  readonly previewId: string | undefined
}

const createFromHash = Effect.fnUntraced(function* (assets: Shape, { hash, name, ...described }: FromHash) {
  if (!assets.hashing) {
    return yield* hashingDisabled
  }
  const content = AssetStore.byHash(yield* Ref.get(assets.store), hash)
  if (Option.isNone(content)) {
    return yield* new Refusal({
      status: 404,
      code: "ASSET_NOT_FOUND",
      message: `Asset content ${hash} does not exist`
    })
  }
  const id = yield* Python.uuid4
  const { digest } = content.value
  const asset = yield* change(assets, (store, now) =>
    AssetStore.create(store, now, content.value, {
      ...described,
      id,
      name: recordName(name ?? digest, digest),
      promptId: undefined
    })
  )
  return yield* created(assets, asset)
})

// `resolve_destination_from_tags`: the folder an upload with these tags goes to.
const destination = (
  tags: ReadonlyArray<string>,
  modelFolders: ReadonlyArray<string>
): Result.Result<ReadonlyArray<string>, Refusal> => {
  if (!Array.isReadonlyArrayNonEmpty(tags)) {
    return Result.fail(invalidBody("tags are required for new asset uploads"))
  }
  const roles = Array.intersection(["input", "models", "output"], tags)
  if (roles.length !== 1) {
    return Result.fail(invalidBody("uploads require exactly one destination role: input, models, or output"))
  }
  if (!Array.contains(roles, "models")) {
    return Result.succeed(Array.contains(roles, "input") ? inputFolder : outputFolder)
  }
  const prefix = "model_type:"
  const types = Array.filter(tags, (tag) => String.startsWith(tag, prefix))
  const [folder = ""] = Array.map(types, (tag) => String.slice(tag, prefix.length))
  if (types.length !== 1 || folder === "") {
    return Result.fail(invalidBody("models uploads require exactly one model_type:<folder_name> tag"))
  }
  return Array.contains(modelFolders, folder)
    ? Result.succeed([...modelsFolder, folder])
    : Result.fail(invalidBody(`unknown model category '${folder}'`))
}

const upload = Effect.fnUntraced(function* (assets: Shape) {
  const { file, hash, ...spec } = yield* uploadSpec(assets)
  const givenName = Option.getOrUndefined(spec.name)
  if (Option.isNone(file)) {
    // `uploadSpec` lets no upload through that has neither.
    return yield* Option.match(hash, {
      onNone: () => Effect.die("an upload without a file or a hash"),
      onSome: (known) => createFromHash(assets, { ...spec, hash: known, name: givenName })
    })
  }
  const { content: bytes, name: clientName } = file.value
  const digest = blake3(bytes)
  if (Option.exists(hash, (expected) => expected !== `blake3:${digest}`)) {
    return yield* new Refusal({
      status: 400,
      code: "HASH_MISMATCH",
      message: "Uploaded file hash does not match provided hash."
    })
  }
  const described = {
    ...spec,
    id: yield* Python.uuid4,
    name: recordName(givenName ?? clientName, "upload"),
    tags: Array.union(spec.tags, ["uploaded"]),
    promptId: undefined
  }
  // Bytes ComfyUI has already, wherever they are, are not written again.
  const known = AssetStore.byHash(yield* Ref.get(assets.store), `blake3:${digest}`)
  if (Option.isSome(known)) {
    return yield* created(
      assets,
      yield* change(assets, (store, now) => AssetStore.create(store, now, known.value, described))
    )
  }
  const folder = yield* Effect.fromResult(destination(spec.tags, assets.modelFolders))
  const named = clientName === "" ? (givenName ?? "") : clientName
  const [, extension] = Python.splitext(Python.basename(named))
  const path = pathOf([...folder, `${digest}${extension.length > 16 ? "" : extension}`])
  yield* Ref.update(assets.files, (files) => Record.set(files, path, bytes))
  yield* noteUpload(assets.uploaded, path)
  const mimeType = spec.mimeType ?? Option.getOrElse(guessType(named), () => "application/octet-stream")
  return yield* created(
    assets,
    yield* change(assets, (store, now) =>
      AssetStore.create(store, now, { path, size: bytes.length, digest, hashed: true }, { ...described, mimeType })
    )
  )
})

const systemTags = ["missing", "preview"]

const tagsToChange = Effect.fnUntraced(function* (what: "add" | "remove", body: unknown) {
  const read = yield* reading(TagsBody, body, `Invalid JSON body for tags ${what}.`)
  const tags = normalized(read.tags)
  const system = Array.findFirst(tags, (tag) => Array.contains(systemTags, tag))
  if (Option.isSome(system)) {
    return yield* new Refusal({
      status: 400,
      code: "SYSTEM_TAG_FORBIDDEN",
      message: `Tag '${system.value}' is system-managed and cannot be modified via the API`
    })
  }
  return tags
})

/** The routes of the Assets API. ComfyUI has them under `/api` alone. */
export const Routes = Layer.mergeAll(
  // Effect's router gives a HEAD request to the GET route. ComfyUI has only HEAD here.
  HttpRouter.add(
    "GET",
    "/api/assets/hash/:hash",
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      request.method !== "HEAD"
        ? Effect.succeed(empty(404))
        : Effect.flatMap(HttpRouter.params, ({ hash = "" }) =>
            answer(
              Effect.fnUntraced(function* ({ store }) {
                const sent = decodeSentHash(hash)
                if (Option.isNone(sent)) {
                  return yield* new Refusal({
                    status: 400,
                    code: "INVALID_HASH",
                    message: "hash must be like 'blake3:<hex>'"
                  })
                }
                const found = AssetStore.byHash(yield* Ref.get(store), sent.value)
                return empty(Option.isSome(found) ? 200 : 404)
              })
            )
          )
    )
  ),
  HttpRouter.add(
    "GET",
    "/api/assets",
    answer(
      Effect.fnUntraced(function* ({ store }) {
        const page = yield* listPage()
        return json(yield* Effect.fromResult(AssetStore.list(yield* Ref.get(store), page)))
      })
    )
  ),
  HttpRouter.add(
    "POST",
    "/api/assets",
    answer((assets) => upload(assets))
  ),
  HttpRouter.add(
    "POST",
    "/api/assets/from-hash",
    answer(
      Effect.fnUntraced(function* (assets) {
        const body = yield* postedJson(assets, "/api/assets/from-hash")
        const read = yield* reading(FromHashBody, body, "Validation failed.")
        const tags = normalized(read.tags ?? [])
        if (Array.contains(tags, "preview")) {
          return yield* reservedPreview
        }
        return yield* createFromHash(assets, {
          hash: read.hash,
          name: read.name,
          tags,
          userMetadata: read.user_metadata ?? {},
          mimeType: read.mime_type,
          previewId: read.preview_id
        })
      })
    )
  ),
  assetRoute(
    "GET",
    "",
    Effect.fnUntraced(function* (assets, id) {
      const store = yield* Ref.get(assets.store)
      return json(AssetStore.toJson(store, yield* Effect.fromResult(AssetStore.get(store, id))))
    })
  ),
  assetRoute(
    "GET",
    "/content",
    Effect.fnUntraced(function* (assets, id) {
      const store = yield* Ref.get(assets.store)
      const asset = yield* Effect.fromResult(AssetStore.get(store, id))
      const files = yield* Ref.get(assets.files)
      const file = Option.flatMap(AssetStore.pathOfAsset(store, asset), (path) =>
        Option.map(Record.get(files, path), (bytes) => ({ bytes, type: typeOf(path, Option.some(asset)) }))
      )
      if (Option.isNone(file)) {
        return yield* new Refusal({
          status: 404,
          code: "FILE_NOT_FOUND",
          message: "Underlying file not found on disk."
        })
      }
      const now = yield* microseconds
      yield* Ref.update(assets.store, (current) => AssetStore.read(current, now, [id]))
      const { bytes, type } = file.value
      const asked = String.toLowerCase(String.trim(Option.getOrElse(yield* queryParam("disposition"), () => "")))
      // A type that can carry a script is only ever downloaded.
      const disposition = asked === "inline" && Option.contains(type, servedType(type)) ? "inline" : "attachment"
      return HttpServerResponse.uint8Array(bytes, {
        contentType: servedType(type),
        headers: {
          "content-disposition": `${disposition}; filename*=UTF-8''${Python.quote(asset.name)}`,
          "x-content-type-options": "nosniff"
        }
      })
    })
  ),
  assetRoute(
    "PUT",
    "",
    Effect.fnUntraced(function* (assets, id) {
      const read = yield* reading(UpdateBody, yield* sentJson, "Validation failed.")
      const update = { name: read.name, userMetadata: read.user_metadata, previewId: read.preview_id }
      if (Array.every(Record.values(update), (value) => value === undefined)) {
        return yield* invalidBody("Validation failed.")
      }
      const asset = yield* change(assets, (store, now) => AssetStore.update(store, now, id, update))
      return json(AssetStore.toJson(yield* Ref.get(assets.store), asset))
    })
  ),
  assetRoute(
    "DELETE",
    "",
    Effect.fnUntraced(function* (assets, id) {
      yield* change(assets, (store) => AssetStore.remove(store, id))
      return empty(204)
    })
  ),
  assetRoute(
    "POST",
    "/tags",
    Effect.fnUntraced(function* (assets, id) {
      const tags = yield* tagsToChange("add", yield* postedJson(assets, `/api/assets/${id}/tags`))
      return json(yield* change(assets, (store, now) => AssetStore.addTags(store, now, id, tags)))
    })
  ),
  assetRoute(
    "DELETE",
    "/tags",
    Effect.fnUntraced(function* (assets, id) {
      const tags = yield* tagsToChange("remove", yield* sentJson)
      return json(yield* change(assets, (store, now) => AssetStore.removeTags(store, now, id, tags)))
    })
  ),
  HttpRouter.add(
    "GET",
    "/api/assets/tags/refine",
    answer(
      Effect.fnUntraced(function* ({ store }) {
        const query = yield* refineTagsQuery()
        return json(AssetStore.refineTags(yield* Ref.get(store), query))
      })
    )
  ),
  HttpRouter.add(
    "GET",
    "/api/tags",
    answer(
      Effect.fnUntraced(function* ({ store }) {
        const page = yield* tagsPage()
        return json(AssetStore.tags(yield* Ref.get(store), page))
      })
    )
  )
)
