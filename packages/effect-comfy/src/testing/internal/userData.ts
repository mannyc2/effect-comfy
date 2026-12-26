/** The user's own files, such as saved workflows (`app/user_manager.py`). */
import { Array, Effect, HashSet, Layer, Option, Order, Record, Ref, Result, String } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Python from "./python.ts"
import { empty, json, queryParam, requestJson, serverError } from "./answers.ts"
import { savedAt } from "./fixtures.ts"
import { FakeState } from "./state.ts"

// The user's data folder: `default`'s, as ComfyUI without `--multi-user` uses.
const userFolder = ["ComfyUI", "user", "default"]

const recordUser = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const state = yield* FakeState
  yield* Ref.update(state.users, (all) => [...all, request.headers["comfy-user"] ?? ""])
})

// The folders a user data path is in, from the top, without the user's own:
// `a` and `a/b` for `a/b/c.json`.
const foldersOf = (path: string): ReadonlyArray<string> => {
  const parts = Array.dropRight(String.split(path, "/"), 1)
  return Array.map(parts, (_, i) => Array.join(Array.take(parts, i + 1), "/"))
}

// The user's data as the routes see it: the files, and the folders, both
// those ComfyUI made and those the files are in.
interface UserData {
  readonly files: Readonly<Record<string, unknown>>
  readonly folders: HashSet.HashSet<string>
}

const userData = Effect.gen(function* () {
  const state = yield* FakeState
  const files = yield* Ref.get(state.files)
  const made = yield* Ref.get(state.folders)
  const holding = HashSet.fromIterable(Array.flatMap(Record.keys(files), (file) => foldersOf(file)))
  return { files, folders: HashSet.union(made, holding) }
})

// The user's folder, `""`, is always there.
const isFolder = (data: UserData, path: string) => path === "" || HashSet.has(data.folders, path)

const exists = (data: UserData, path: string) => Record.has(data.files, path) || isFolder(data, path)

// A user data path as ComfyUI's `get_request_user_filepath` reads it: decoded
// once more when it holds a `%`, then resolved in the user's folder. None when
// it leaves the folder, which ComfyUI refuses.
const userFile = (path: string): Option.Option<string> =>
  Option.map(Python.within(userFolder, Python.resolve(userFolder, Python.unquote(path))), (parts) =>
    Array.join(parts, "/")
  )

// `os.makedirs` of the folder a user data path is in, which ComfyUI's
// `get_request_user_filepath` calls when the folder is not there, before the
// route reads or writes the path. False when it fails: a file stands where a
// folder must go.
const makeFolderOf = Effect.fnUntraced(function* (path: string) {
  const data = yield* userData
  const folders = foldersOf(path)
  const blocked = Array.some(folders, (folder) => Record.has(data.files, folder))
  if (Option.exists(Array.last(folders), (parent) => !exists(data, parent)) && blocked) {
    return false
  }
  // Once made, a folder stays when the files in it go.
  const state = yield* FakeState
  yield* Ref.update(state.folders, (made) =>
    HashSet.union(made, HashSet.fromIterable(Array.filter(folders, (folder) => !Record.has(data.files, folder))))
  )
  return true
})

// ComfyUI's `get_user_data_path`: the user data path in a route parameter,
// which the client sends as one encoded segment, or ComfyUI's answer when it
// leaves the user's folder (403), its folder cannot be made (500), or, when
// asked, it is not there (404). The router has decoded the parameter once, as
// aiohttp's `match_info` has, and `userFile` decodes it once more, as
// `get_request_user_filepath` does.
const userDataPath = Effect.fnUntraced(function* (name: "file" | "dest", mustExist: boolean) {
  const params = yield* HttpRouter.params
  const path = userFile(
    Option.getOrElse(
      Option.flatMap(Record.get(params, name), (value) => Option.fromUndefinedOr(value)),
      () => ""
    )
  )
  if (Option.isNone(path)) {
    return Result.fail(empty(403))
  }
  if (!(yield* makeFolderOf(path.value))) {
    return Result.fail(serverError)
  }
  if (mustExist && !exists(yield* userData, path.value)) {
    return Result.fail(empty(404))
  }
  return Result.succeed(path.value)
})

// The files `glob` finds in a user data folder, by path from it: those in
// it, or with `recurse` in every folder below it too. Like `glob`, it passes
// over names that start with `.`. A file has nothing in it.
const globbed = (data: UserData, folder: string, recurse: boolean): ReadonlyArray<string> => {
  const prefix = folder === "" ? "" : `${folder}/`
  return Array.filter(
    Array.filterMap(Record.keys(data.files), (file) =>
      String.startsWith(file, prefix) ? Result.succeed(String.slice(file, prefix.length)) : Result.failVoid
    ),
    (path) => {
      const parts = String.split(path, "/")
      return (recurse || parts.length === 1) && !Array.some(parts, (part) => String.startsWith(part, "."))
    }
  )
}

type Listed =
  | { readonly name: string; readonly path: string; readonly type: "directory" }
  | {
      readonly name: string
      readonly path: string
      readonly type: "file"
      readonly size: number
      readonly modified: number
    }

const isIn = (folder: string, path: string) => Array.join(Array.dropRight(String.split(path, "/"), 1), "/") === folder

// `os.walk` from a user data folder, as `GET /v2/userdata` takes it: at each
// level its folders, then its files, then what each folder holds, with paths
// from the user's folder. Each level is in order of name here, where ComfyUI
// gets the file system's order.
const walk = (data: UserData, folder: string): ReadonlyArray<Listed> => {
  const byName = (paths: Iterable<string>) =>
    Array.sort(
      Array.filter(Array.fromIterable(paths), (path) => isIn(folder, path)),
      Order.mapInput(Python.strOrder, (path: string) => Python.basename(path))
    )
  const folders = byName(data.folders)
  return [
    ...Array.map(folders, (path): Listed => ({ name: Python.basename(path), path, type: "directory" })),
    ...Array.map(byName(Record.keys(data.files)), (path): Listed => ({
      name: Python.basename(path),
      path,
      type: "file",
      size: 100,
      modified: savedAt
    })),
    ...Array.flatMap(folders, (path) => walk(data, path))
  ]
}

// How `GET /v2/userdata` sorts the walk: folders first, then by name in lower
// case. The sort is stable, so names that are the same keep the walk's order.
const listingOrder: Order.Order<Listed> = Order.combine(
  Order.mapInput(Order.Boolean, (entry: Listed) => entry.type !== "directory"),
  Order.mapInput(Python.strOrder, (entry: Listed) => String.toLowerCase(entry.name))
)

// A file's details, as `full_info=true` asks for, its times in whole milliseconds.
const fileInfo = (path: string) => {
  const millis = Math.trunc(savedAt * 1000)
  return { path, size: 100, modified: millis, created: millis }
}

// A flag ComfyUI reads with `.lower() == "true"`.
const flag = (name: string) =>
  Effect.map(queryParam(name), (value) => Option.exists(value, (text) => String.toLowerCase(text) === "true"))

// Whether to answer a write with the file's details, or only its path.
const fullInfo = flag("full_info")

// ComfyUI overwrites unless told `overwrite=false`.
const overwrites = Effect.map(queryParam("overwrite"), (value) => !Option.contains(value, "false"))

const conflict = HttpServerResponse.text("File already exists", { status: 409 })

/** The user's files: listed, read, written, moved and removed. */
export const UserDataRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/v2/userdata",
    Effect.gen(function* () {
      yield* recordUser
      // ComfyUI decodes the path once more, and `get_request_user_filepath`
      // once more again when it still holds a `%`.
      const requested = Python.unquote(Option.getOrElse(yield* queryParam("path"), () => ""))
      const path = requested === "" ? Option.some("") : userFile(requested)
      if (Option.isNone(path)) {
        return HttpServerResponse.text("Invalid path requested", { status: 400 })
      }
      const data = yield* userData
      if (!exists(data, path.value)) {
        return HttpServerResponse.text("Requested path not found", { status: 404 })
      }
      if (!isFolder(data, path.value)) {
        return HttpServerResponse.text("Requested path is not a directory", { status: 400 })
      }
      return json(Array.sort(walk(data, path.value), listingOrder))
    })
  ),
  HttpRouter.add(
    "GET",
    "/userdata",
    Effect.gen(function* () {
      yield* recordUser
      const dir = Option.getOrElse(yield* queryParam("dir"), () => "")
      if (dir === "") {
        return HttpServerResponse.text("Directory not provided", { status: 400 })
      }
      const path = userFile(dir)
      if (Option.isNone(path)) {
        return HttpServerResponse.text("Invalid directory", { status: 403 })
      }
      if (!(yield* makeFolderOf(path.value))) {
        return serverError
      }
      const data = yield* userData
      if (!exists(data, path.value)) {
        return HttpServerResponse.text("Directory not found", { status: 404 })
      }
      const listed = globbed(data, path.value, yield* flag("recurse"))
      return (yield* flag("full_info"))
        ? json(Array.map(listed, (file) => fileInfo(file)))
        : (yield* flag("split"))
          ? json(Array.map(listed, (file) => [file, ...String.split(file, "/")]))
          : json(listed)
    })
  ),
  HttpRouter.add(
    "GET",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userDataPath("file", true)
      if (Result.isFailure(path)) {
        return path.failure
      }
      const files = yield* Ref.get((yield* FakeState).files)
      return Option.match(Record.get(files, path.success), { onNone: () => empty(404), onSome: (file) => json(file) })
    })
  ),
  HttpRouter.add(
    "POST",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userDataPath("file", false)
      if (Result.isFailure(path)) {
        return path.failure
      }
      const data = yield* userData
      if (!(yield* overwrites) && exists(data, path.success)) {
        return conflict
      }
      // ComfyUI writes a temporary file in the folder, then replaces the path
      // with it: an `OSError` when the folder is a file or the path a folder,
      // which it answers with a bare 400.
      if (
        isFolder(data, path.success) ||
        Option.exists(Array.last(foldersOf(path.success)), (folder) => Record.has(data.files, folder))
      ) {
        return empty(400)
      }
      const body = yield* Effect.orDie(requestJson)
      yield* Ref.update((yield* FakeState).files, (saved) => Record.set(saved, path.success, body))
      return json((yield* fullInfo) ? fileInfo(path.success) : path.success)
    })
  ),
  HttpRouter.add(
    "POST",
    "/userdata/:file/move/:dest",
    Effect.gen(function* () {
      yield* recordUser
      const from = yield* userDataPath("file", true)
      if (Result.isFailure(from)) {
        return from.failure
      }
      const to = yield* userDataPath("dest", false)
      if (Result.isFailure(to)) {
        return to.failure
      }
      const data = yield* userData
      if (!(yield* overwrites) && exists(data, to.success)) {
        return conflict
      }
      // The fake moves files only, where `shutil.move` moves a folder too.
      const moved = Record.get(data.files, from.success)
      if (Option.isNone(moved)) {
        return empty(404)
      }
      // `shutil.move` onto a folder moves into it, under the same name, and
      // fails when that is taken.
      const target = !isFolder(data, to.success)
        ? to.success
        : to.success === ""
          ? Python.basename(from.success)
          : `${to.success}/${Python.basename(from.success)}`
      if (target !== to.success && exists(data, target)) {
        return serverError
      }
      yield* Ref.set((yield* FakeState).files, Record.set(Record.remove(data.files, from.success), target, moved.value))
      return json((yield* fullInfo) ? fileInfo(target) : target)
    })
  ),
  HttpRouter.add(
    "DELETE",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userDataPath("file", true)
      if (Result.isFailure(path)) {
        return path.failure
      }
      // `os.remove` raises on a folder, which ComfyUI does not catch.
      if (isFolder(yield* userData, path.success)) {
        return serverError
      }
      yield* Ref.update((yield* FakeState).files, (saved) => Record.remove(saved, path.success))
      return HttpServerResponse.empty({ status: 204 })
    })
  )
)
