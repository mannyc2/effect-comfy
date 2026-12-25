/** The addresses of the server that the page asks by itself, beside `/rpc`. */
import type { RunRecord } from "effect-comfy/records"

export const rpcPath = "/rpc"

/** `POST` with the code of the link as `{ "code": "…" }` logs in. */
export const sessionPath = "/session"

/** A kept file of a run. */
export const filePath = (run: RunRecord.RunId, index: number): string => `/runs/${run}/files/${index}`

/** The last preview of a run. Each `count` has its own address, so that the picture is read again. */
export const previewPath = (run: RunRecord.RunId, count: number): string => `/runs/${run}/preview/${count}`
