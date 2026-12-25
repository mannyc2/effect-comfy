/**
 * How a content mapper starts: with its answer to `initialize`, TypeScript's
 * first message, before it loads anything else.
 *
 * TypeScript 7.1 reports an error when it has no answer after five seconds, and
 * sets no limit for the messages after that. A mapper that uses Effect loads
 * hundreds of files, which can take that long on a busy computer. So this file
 * imports nothing, and `contentMapper.ts` has its framing from here.
 */

const blankLine = "\r\n\r\n"

/** A message as in the Language Server Protocol: after a `Content-Length` header, its size in bytes, and a blank line. */
export const framed = (message: string | Uint8Array): Uint8Array => {
  const bytes = Buffer.from(message)
  return Buffer.concat([Buffer.from(`Content-Length: ${bytes.length}${blankLine}`), bytes])
}

/** The first message in `bytes`, and the bytes after it, once all of it is there. */
export const firstMessage = (bytes: Uint8Array): readonly [message: Uint8Array, rest: Uint8Array] | undefined => {
  const received = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
  const header = received.indexOf(blankLine)
  if (header === -1) {
    return undefined
  }
  const length = /^content-length: *(\d+)/imu.exec(received.toString("latin1", 0, header))?.[1]
  const start = header + blankLine.length
  // A header without a length leaves an empty message, which is no JSON, and is answered as such.
  const end = start + Number(length ?? 0)
  return received.length < end ? undefined : [received.subarray(start, end), received.subarray(end)]
}

const answer = (request: string, result: unknown): string =>
  // oxlint-disable-next-line effecttsgo/global-json -- `Schema` is not loaded yet
  JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(request).id, result })

/**
 * Answers `initialize`, and leaves what comes after it in `stdin`. TypeScript
 * names the mapper by `diagnosticSource` where it reports a wrong option.
 */
// oxlint-disable-next-line effecttsgo/async-function -- `Effect` is not loaded yet
export const answerInitialize = async (
  { stdin, stdout }: Pick<NodeJS.Process, "stdin" | "stdout">,
  diagnosticSource: string
): Promise<void> => {
  let received: Uint8Array = new Uint8Array()
  // `for await (const chunk of stdin)` would close stdin when it is done.
  for await (const chunk of stdin.iterator({ destroyOnReturn: false })) {
    received = Buffer.concat([received, chunk])
    const next = firstMessage(received)
    if (next !== undefined) {
      const [request, rest] = next
      stdout.write(framed(answer(request.toString(), { positionEncoding: "utf-16", diagnosticSource })))
      stdin.unshift(rest)
      return
    }
  }
}
