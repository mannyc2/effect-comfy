/**
 * ComfyUI's asset database, as the fake keeps it in memory: what ComfyUI
 * 0.48.0's `app/assets` records of files, how it finds them, and why it
 * refuses to. `assetRoutes.ts` serves it.
 *
 * Every time is in microseconds since 1970, as ComfyUI's cursors have it, and
 * no two are the same: as on a real server, two records made one after the
 * other sort in that order, even when a test's clock stands still.
 */
import { Array, Data, HashSet, Option, Order, Record, Result, Schema, String } from "effect"
import type * as ComfySchema from "../../ComfySchema.ts"
import { guessType } from "./answers.ts"
import { modelsFolder, pathOf, refOf } from "./folders.ts"
import * as Python from "./python.ts"

/** Why ComfyUI refuses a request, in the words of its answer. */
export class Refusal extends Data.TaggedError("Refusal")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {}

export const invalidBody = (message: string) => new Refusal({ status: 400, code: "INVALID_BODY", message })

const notFound = (message: string) => new Refusal({ status: 404, code: "ASSET_NOT_FOUND", message })

/** A file as ComfyUI knows it, whatever assets are made of it. */
export interface Content {
  readonly path: string
  readonly size: number
  /** Its BLAKE3 digest. ComfyUI knows it only once the file is `hashed`. */
  readonly digest: string
  readonly hashed: boolean
}

interface StoredContent extends Content {
  /** Whether the file is gone, or has other bytes by now. */
  readonly missing: boolean
}

interface Described {
  readonly id: string
  readonly name: string
  readonly tags: ReadonlyArray<string>
  readonly userMetadata: Readonly<Record<string, unknown>>
  readonly mimeType: string | undefined
  readonly previewId: string | undefined
  readonly promptId: string | undefined
}

/** One asset. Several can be of the same file. */
export interface Asset extends Described {
  /** Which of the store's contents it is of. */
  readonly content: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastAccessedAt: number | undefined
}

export interface Store {
  readonly contents: ReadonlyArray<StoredContent>
  readonly assets: ReadonlyArray<Asset>
  /** Every tag there ever was: ComfyUI keeps one no asset has any more. */
  readonly tagNames: HashSet.HashSet<string>
  /** The last time it gave out. */
  readonly latest: number
}

export const empty: Store = { contents: [], assets: [], tagNames: HashSet.empty(), latest: 0 }

/** What a change gives, and the store after it: the same one when it was refused. */
export type Changed<A> = readonly [answer: Result.Result<A, Refusal>, store: Store]

const at = (store: Store, now: number): Store => ({ ...store, latest: Math.max(now, store.latest + 1) })

const find = (store: Store, id: string): Option.Option<Asset> =>
  Array.findFirst(store.assets, (asset) => asset.id === id)

const contentOf = (store: Store, asset: Asset): Option.Option<StoredContent> => Array.get(store.contents, asset.content)

const replace = (store: Store, changed: Asset): Store => ({
  ...store,
  assets: Array.map(store.assets, (asset) => (asset.id === changed.id ? changed : asset)),
  tagNames: HashSet.union(store.tagNames, HashSet.fromIterable(changed.tags))
})

const sorted = (tags: Iterable<string>): ReadonlyArray<string> => Array.sort(tags, Python.strOrder)

/** The files at `paths` are gone, or about to have other bytes: their assets stay, tagged `missing`. */
export const retire = (store: Store, paths: ReadonlyArray<string>): Store => {
  const isGone = (content: StoredContent) => !content.missing && Array.contains(paths, content.path)
  return {
    ...store,
    contents: Array.map(store.contents, (content) => (isGone(content) ? { ...content, missing: true } : content)),
    assets: Array.map(store.assets, (asset) =>
      Option.exists(contentOf(store, asset), (content) => isGone(content))
        ? { ...asset, tags: Array.union(asset.tags, ["missing"]) }
        : asset
    )
  }
}

// The file as the store has it from now on: what it knew at that path, when
// the bytes are the same, or else a new one in its place.
const settle = (store: Store, file: Content): readonly [index: number, store: Store] =>
  Option.match(
    Array.findFirstIndex(
      store.contents,
      (content) => !content.missing && content.path === file.path && content.digest === file.digest
    ),
    {
      onNone: () => {
        const retired = retire(store, [file.path])
        return [
          retired.contents.length,
          { ...retired, contents: Array.append(retired.contents, { ...file, missing: false }) }
        ]
      },
      onSome: (index) => [
        index,
        {
          ...store,
          contents: Array.map(store.contents, (content, i) =>
            i === index ? { ...content, hashed: content.hashed || file.hashed } : content
          )
        }
      ]
    }
  )

const unknownPreview = (id: string) => `preview_id '${id}' does not reference an existing asset`

/** Makes an asset of a file. */
export const create = (store: Store, now: number, file: Content, described: Described): Changed<Asset> => {
  const { previewId } = described
  if (previewId !== undefined && Option.isNone(find(store, previewId))) {
    return [Result.fail(invalidBody(unknownPreview(previewId))), store]
  }
  const [content, settled] = settle(at(store, now), file)
  const asset: Asset = {
    ...described,
    content,
    createdAt: settled.latest,
    updatedAt: settled.latest,
    lastAccessedAt: undefined
  }
  return [Result.succeed(asset), replace({ ...settled, assets: Array.append(settled.assets, asset) }, asset)]
}

/**
 * The file with this hash: one ComfyUI hashed that is still there, and not in
 * the temp folder, which it empties as it starts.
 */
export const byHash = (store: Store, hash: string): Option.Option<Content> =>
  Array.findFirst(
    store.contents,
    (content) =>
      content.hashed &&
      !content.missing &&
      `blake3:${content.digest}` === hash &&
      !Option.exists(refOf(content.path), (ref) => ref.type === "temp")
  )

export const get = (store: Store, id: string): Result.Result<Asset, Refusal> =>
  Result.fromOption(find(store, id), () => notFound(`AssetReference ${id} not found`))

/** The path of an asset's file, while the file is there. */
export const pathOfAsset = (store: Store, asset: Asset): Option.Option<string> =>
  Option.map(
    Option.filter(contentOf(store, asset), (content) => !content.missing),
    (content) => content.path
  )

/** The assets of the file at `path`, in the order they were made. */
export const assetsAt = (store: Store, path: string): ReadonlyArray<Asset> =>
  Array.filter(store.assets, (asset) => Option.contains(pathOfAsset(store, asset), path))

/** Notes that the files of these assets were read. */
export const read = (store: Store, now: number, ids: ReadonlyArray<string>): Store => {
  const next = at(store, now)
  return {
    ...next,
    assets: Array.map(next.assets, (asset) =>
      Array.contains(ids, asset.id) ? { ...asset, lastAccessedAt: next.latest } : asset
    )
  }
}

export interface Update {
  readonly name: string | undefined
  readonly userMetadata: Readonly<Record<string, unknown>> | undefined
  readonly previewId: string | undefined
}

export const update = (
  store: Store,
  now: number,
  id: string,
  { name, previewId, userMetadata }: Update
): Changed<Asset> => {
  if (previewId === id) {
    return [Result.fail(invalidBody("An asset cannot be its own preview_id.")), store]
  }
  return Option.match(find(store, id), {
    onNone: () => [Result.fail(notFound(`Asset ${id} not found`)), store],
    onSome: (asset) => {
      if (previewId !== undefined && Option.isNone(find(store, previewId))) {
        return [Result.fail(notFound(unknownPreview(previewId))), store]
      }
      const next = at(store, now)
      // Giving an asset the name it has changes nothing.
      const changes = userMetadata !== undefined || previewId !== undefined || (name ?? asset.name) !== asset.name
      const changed: Asset = {
        ...asset,
        name: name ?? asset.name,
        userMetadata: userMetadata ?? asset.userMetadata,
        previewId: previewId ?? asset.previewId,
        updatedAt: changes ? next.latest : asset.updatedAt
      }
      return [Result.succeed(changed), replace(next, changed)]
    }
  })
}

/**
 * Forgets an asset. Its file stays, as does what the store knows of the file,
 * and an asset it was the preview of has none any more.
 */
export const remove = (store: Store, id: string): Changed<void> =>
  Option.match(find(store, id), {
    onNone: () => [Result.fail(notFound(`AssetReference ${id} not found.`)), store],
    onSome: () => [
      Result.void,
      {
        ...store,
        assets: Array.filterMap(store.assets, (asset) =>
          asset.id === id
            ? Result.failVoid
            : Result.succeed(asset.previewId === id ? { ...asset, previewId: undefined } : asset)
        )
      }
    ]
  })

// Gives an asset other tags. It is updated only when that changes them.
const retag = <A>(
  store: Store,
  now: number,
  id: string,
  change: (asset: Asset) => readonly [answer: (total: ReadonlyArray<string>) => A, tags: ReadonlyArray<string>]
): Changed<A> =>
  Option.match(find(store, id), {
    onNone: () => [Result.fail(notFound(`Asset ${id} not found`)), store],
    onSome: (asset) => {
      const [answer, tags] = change(asset)
      const next = at(store, now)
      const changed = tags.length === asset.tags.length ? asset : { ...asset, tags, updatedAt: next.latest }
      return [Result.succeed(answer(sorted(tags))), replace(next, changed)]
    }
  })

export const addTags = (store: Store, now: number, id: string, tags: ReadonlyArray<string>) =>
  retag(store, now, id, (asset) => [
    (total) => ({
      added: sorted(Array.difference(tags, asset.tags)),
      already_present: sorted(Array.intersection(tags, asset.tags)),
      total_tags: total
    }),
    Array.union(asset.tags, tags)
  ])

/**
 * Of the tags ComfyUI gives an asset itself, which it lists as `protected`, it
 * now makes only `missing`, which a request may not name at all.
 */
export const removeTags = (store: Store, now: number, id: string, tags: ReadonlyArray<string>) =>
  retag(store, now, id, (asset) => [
    (total) => ({
      removed: sorted(Array.intersection(tags, asset.tags)),
      not_present: sorted(Array.difference(tags, asset.tags)),
      total_tags: total,
      protected: []
    }),
    Array.difference(asset.tags, tags)
  ])

// -----------------------------------------------------------------------------
// Lists
// -----------------------------------------------------------------------------

export interface Page {
  readonly tagsAll: ReadonlyArray<string>
  readonly tagsAny: ReadonlyArray<string>
  readonly tagsNone: ReadonlyArray<string>
  readonly nameContains: string
  readonly limit: number
  readonly offset: number
  readonly after: Option.Option<string>
  readonly sort: ComfySchema.AssetSortBy
  readonly order: ComfySchema.SortOrder
}

// Where an asset is in a list: by a number or by a text, whichever the list
// is sorted by, and then by its id.
interface Position {
  readonly number: number
  readonly text: string
  readonly id: string
}

const byPosition: Order.Order<Position> = Order.Struct({
  number: Order.Number,
  text: Python.strOrder,
  id: Python.strOrder
})

const numberOf: Readonly<Record<Exclude<ComfySchema.AssetSortBy, "name">, (store: Store, asset: Asset) => number>> = {
  size: (store, asset) => Option.match(contentOf(store, asset), { onNone: () => 0, onSome: ({ size }) => size }),
  created_at: (_, asset) => asset.createdAt,
  updated_at: (_, asset) => asset.updatedAt,
  // SQLite sorts one that was never read first.
  last_access_time: (_, asset) => asset.lastAccessedAt ?? -1
}

const positionOf = (store: Store, asset: Asset, sort: ComfySchema.AssetSortBy): Position =>
  sort === "name"
    ? { number: 0, text: asset.name, id: asset.id }
    : { number: numberOf[sort](store, asset), text: "", id: asset.id }

const Cursor = Schema.StringFromBase64Url.pipe(
  Schema.decodeTo(
    Schema.fromJsonString(
      Schema.Struct({
        s: Schema.Literals(["created_at", "updated_at", "name", "size"]),
        v: Schema.String,
        id: Schema.NonEmptyString,
        o: Schema.Literals(["asc", "desc"])
      })
    )
  )
)
const decodeCursor = Schema.decodeUnknownOption(Cursor)
const encodeCursor = Schema.encodeOption(Cursor)

const invalidCursor = (message: string) => new Refusal({ status: 400, code: "INVALID_CURSOR", message })

const cursorPosition = (after: string, { order, sort }: Page): Result.Result<Position, Refusal> => {
  if (sort === "last_access_time") {
    return Result.fail(invalidCursor("cursor pagination is not supported for sort='last_access_time'"))
  }
  const cursor = decodeCursor(after)
  if (Option.isNone(cursor)) {
    return Result.fail(invalidCursor("payload: expected object"))
  }
  const { id, o, s, v } = cursor.value
  if (o !== order) {
    return Result.fail(invalidCursor(`cursor order '${o}' does not match request order '${order}'`))
  }
  if (s !== sort) {
    return Result.fail(invalidCursor(`cursor sort field '${s}' does not match request sort '${sort}'`))
  }
  return sort === "name"
    ? Result.succeed({ number: 0, text: v, id })
    : Result.map(
        Result.fromOption(Python.int(v), () => invalidCursor("value is not a valid integer")),
        (number) => ({ number, text: "", id })
      )
}

const cursorAt = ({ id, number, text }: Position, { order, sort }: Page): Option.Option<string> =>
  sort === "last_access_time"
    ? Option.none()
    : encodeCursor({ s: sort, v: sort === "name" ? text : `${number}`, id, o: order })

const has = (asset: Asset, tag: string): boolean => Array.contains(asset.tags, tag)

export interface AssetFilter {
  readonly tagsAll: ReadonlyArray<string>
  readonly tagsAny: ReadonlyArray<string>
  readonly tagsNone: ReadonlyArray<string>
  readonly nameContains: string
}

const matchingAssets = (store: Store, filter: AssetFilter): ReadonlyArray<Asset> =>
  Array.filter(
    store.assets,
    (asset) =>
      Array.every(filter.tagsAll, (tag) => has(asset, tag)) &&
      (!Array.isReadonlyArrayNonEmpty(filter.tagsAny) || Array.some(filter.tagsAny, (tag) => has(asset, tag))) &&
      !Array.some(filter.tagsNone, (tag) => has(asset, tag)) &&
      String.includes(String.toLowerCase(asset.name), String.toLowerCase(filter.nameContains))
  )

/** `GET /api/assets`. */
export const list = (store: Store, page: Page) =>
  Result.map(Result.transposeOption(Option.map(page.after, (after) => cursorPosition(after, page))), (after) => {
    const matching = matchingAssets(store, page)
    const order = page.order === "asc" ? byPosition : Order.flip(byPosition)
    const listed = Array.sort(
      Array.map(matching, (asset) => ({ asset, position: positionOf(store, asset, page.sort) })),
      Order.mapInput(order, (entry: { readonly position: Position }) => entry.position)
    )
    // With a cursor, ComfyUI does not read `offset`.
    const rest = Option.match(after, {
      onNone: () => Array.drop(listed, page.offset),
      onSome: (position) => Array.filter(listed, (entry) => Order.isGreaterThan(order)(entry.position, position))
    })
    const shown = Array.take(rest, page.limit)
    const more = rest.length > shown.length
    return {
      assets: Array.map(shown, ({ asset }) => toJson(store, asset)),
      total: matching.length,
      has_more: more,
      next_cursor: more
        ? Option.getOrUndefined(Option.flatMap(Array.last(shown), ({ position }) => cursorAt(position, page)))
        : undefined
    }
  })

export interface TagsPage {
  readonly prefix: string
  readonly limit: number
  readonly offset: number
  readonly order: ComfySchema.TagSortBy
  readonly includeZero: boolean
}

/** `GET /api/tags`. */
export const tags = (store: Store, { includeZero, limit, offset, order, prefix }: TagsPage) => {
  const byName = Order.mapInput(Python.strOrder, (tag: ComfySchema.TagCount) => tag.name)
  const mostUsed = Order.mapInput(Order.flip(Order.Number), (tag: ComfySchema.TagCount) => tag.count)
  const listed = Array.sort(
    Array.filter(
      Array.map(Array.fromIterable(store.tagNames), (name) => ({
        name,
        count: Array.countBy(store.assets, (asset) => has(asset, name))
      })),
      (tag) => String.startsWith(tag.name, prefix) && (includeZero || tag.count > 0)
    ),
    order === "name_asc" ? byName : Order.combine(mostUsed, byName)
  )
  const shown = Array.take(Array.drop(listed, offset), limit)
  return { tags: shown, total: listed.length, has_more: offset + shown.length < listed.length }
}

export interface RefineTagsQuery extends AssetFilter {
  readonly limit: number
}

/** `GET /api/assets/tags/refine`. */
export const refineTags = (store: Store, query: RefineTagsQuery) => {
  const matching = matchingAssets(store, query)
  const byName = Order.mapInput(Python.strOrder, (tag: ComfySchema.TagCount) => tag.name)
  const mostUsed = Order.mapInput(Order.flip(Order.Number), (tag: ComfySchema.TagCount) => tag.count)
  const counts = Array.filter(
    Array.map(Array.fromIterable(store.tagNames), (name) => ({
      name,
      count: Array.countBy(matching, (asset) => has(asset, name))
    })),
    (tag) => tag.count > 0
  )
  const shown = Array.take(Array.sort(counts, Order.combine(mostUsed, byName)), query.limit)
  return {
    tag_counts: Record.fromEntries(Array.map(shown, ({ count, name }) => [name, count] as const))
  }
}

// -----------------------------------------------------------------------------
// An asset as ComfyUI answers with it
// -----------------------------------------------------------------------------

// The extensions ComfyUI takes a model from: `folder_paths.supported_pt_extensions`.
const modelExtensions = String.split(".ckpt .pt .pt2 .bin .pth .safetensors .pkl .sft", " ")

const insideModels = (path: string): Option.Option<string> => {
  const prefix = `${pathOf(modelsFolder)}/`
  return String.startsWith(path, prefix) ? Option.some(String.slice(path, prefix.length)) : Option.none()
}

/** The name `GET /models/{folder}` lists the file at `path` by, when it is a model in that folder. */
export const modelIn = (folder: string, path: string): Option.Option<string> =>
  Option.flatMap(insideModels(path), (inside) =>
    String.startsWith(inside, `${folder}/`) &&
    Array.contains(modelExtensions, String.toLowerCase(Python.splitext(inside)[1]))
      ? Option.some(String.slice(inside, folder.length + 1))
      : Option.none()
  )

const locate = (path: string): { readonly displayName?: string; readonly loaderPath?: string } =>
  Option.match(refOf(path), {
    onSome: ({ filename, subfolder }) => {
      const inside = subfolder === "" ? filename : `${subfolder}/${filename}`
      return { displayName: inside, loaderPath: inside }
    },
    onNone: () =>
      Option.match(insideModels(path), {
        onNone: () => ({}),
        onSome: (inside) => {
          const [folder] = String.split(inside, "/")
          return {
            displayName: inside,
            ...Option.match(modelIn(folder, path), { onNone: () => ({}), onSome: (loaderPath) => ({ loaderPath }) })
          }
        }
      })
  })

// `/api/view` serves no models.
const viewUrl = (path: string): Option.Option<string> =>
  Option.map(
    refOf(path),
    ({ filename, subfolder, type }) =>
      `/api/view?type=${type}&filename=${Python.quote(filename)}${subfolder === "" ? "" : `&subfolder=${Python.quote(subfolder)}`}`
  )

const neverSelfMimeTypes = ["image/x-exr", "image/vnd.radiance"]

// Whether a browser can show the file itself: not an EXR or HDR image.
const showsItself = (mimeType: string | undefined, path: string): boolean => {
  const lower = String.toLowerCase(mimeType ?? Option.getOrElse(guessType(Python.basename(path)), () => ""))
  return (
    /^(?:image|video|audio|text)\//u.test(lower) &&
    !Array.contains(neverSelfMimeTypes, lower) &&
    !/\.(?:exr|hdr)$/iu.test(path)
  )
}

const previewOf = (store: Store, asset: Asset): { readonly preview_id?: string; readonly preview_url?: string } => {
  const { previewId } = asset
  const path = Option.flatMap(previewId === undefined ? Option.some(asset) : find(store, previewId), (shown) =>
    pathOfAsset(store, shown)
  )
  if (Option.isNone(path)) {
    return {}
  }
  const url = viewUrl(path.value)
  if (previewId !== undefined) {
    return { preview_id: previewId, preview_url: Option.getOrElse(url, () => `/api/assets/${previewId}/content`) }
  }
  return Option.isSome(url) && showsItself(asset.mimeType, path.value) ? { preview_url: url.value } : {}
}

/** The asset's JSON; ComfyUI leaves out a field without a value, as `undefined` is. */
export const toJson = (store: Store, asset: Asset) => {
  const content = Option.getOrUndefined(contentOf(store, asset))
  const located = content === undefined ? {} : locate(content.path)
  return {
    id: asset.id,
    name: asset.name,
    hash: content?.hashed === true ? `blake3:${content.digest}` : undefined,
    loader_path: located.loaderPath,
    display_name: located.displayName,
    is_immutable: false,
    size: content?.size,
    mime_type: asset.mimeType,
    tags: sorted(asset.tags),
    ...previewOf(store, asset),
    user_metadata: asset.userMetadata,
    job_id: asset.promptId,
    prompt_id: asset.promptId,
    created_at: Python.isoformat(asset.createdAt),
    updated_at: Python.isoformat(asset.updatedAt),
    last_access_time: asset.lastAccessedAt === undefined ? undefined : Python.isoformat(asset.lastAccessedAt)
  }
}
