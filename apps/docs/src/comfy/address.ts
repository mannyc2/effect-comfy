/** Where a ComfyUI is, as people write it down. */
import { Option, Result, String } from "effect"
import { Url } from "effect/http"

/** ComfyUI's own port. */
const usual = "8188"
export const nextDoor = `127.0.0.1:${usual}`

const isNumeric = (host: string): boolean => /^\d+(\.\d+){3}$|^\[/.test(host)
/** A name without a dot, or one that only a network at home knows. */
const isNearby = (host: string): boolean => !String.includes(host, ".") || /\.(local|lan|home|internal)$/.test(host)

/** The address to call. One without a scheme or a port gets those that ComfyUI has when it starts. */
export const addressOf = (typed: string): Option.Option<string> => {
  const text = String.trim(typed)
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(text)
  return Option.flatMap(Result.getSuccess(Url.fromString(hasScheme ? text : `http://${text}`)), (url) => {
    const { host, hostname, pathname, port, protocol } = url
    if (text === "" || hostname === "" || !/^https?:$/.test(protocol)) {
      return Option.none()
    }
    const path = String.replace(pathname, /\/+$/, "")
    const isAtHome = isNumeric(hostname) || isNearby(hostname)
    const full = hasScheme || port !== "" ? host : isAtHome ? `${host}:${usual}` : host
    // A name out in the world without a port is a proxy's, and those want https.
    const scheme = hasScheme ? protocol : isAtHome || port !== "" ? "http:" : "https:"
    return Option.some(`${scheme}//${full}${path}`)
  })
}

/** On the computer that the browser runs on, which even a page on https may call over http. */
export const isNextDoor = (address: string): boolean =>
  /^http:\/\/(localhost|127(\.\d+){3}|\[::1\]|[^/:]+\.localhost)(:|\/|$)/.test(address)

/** As people write it down. */
export const shortOf = (address: string): string => String.replace(address, /^http:\/\//, "")
