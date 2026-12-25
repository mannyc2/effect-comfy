/** Where a ComfyUI is, as people write it down. */
import { Option, Result, String } from "effect"
import { Url } from "effect/http"

/** ComfyUI's own port. */
const usual = "8188"
export const nextDoor = `127.0.0.1:${usual}`

const isNumeric = (host: string): boolean => /^\d+(\.\d+){3}$|^\[/.test(host)
/** What `--listen` has ComfyUI write. It stands for every address that the computer has, and is none to call. */
const everywhere = /^(0\.0\.0\.0|\[::\])/
/** A name without a dot, or one that only a network at home knows. */
const isAtHome = (host: string): boolean =>
  isNumeric(host) || !String.includes(host, ".") || /\.(local|lan|home|internal)$/.test(host)

/** The address to call. One without a scheme or a port gets those that ComfyUI has when it starts. */
export const addressOf = (typed: string): Option.Option<string> => {
  const text = String.trim(typed)
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(text)
  return Option.flatMap(Result.getSuccess(Url.fromString(hasScheme ? text : `http://${text}`)), (url) => {
    const { hostname, pathname, port, protocol } = url
    const host = String.replace(url.host, everywhere, "127.0.0.1")
    if (text === "" || hostname === "" || !/^https?:$/.test(protocol)) {
      return Option.none()
    }
    const path = String.replace(pathname, /\/+$/, "")
    const isHome = isAtHome(hostname)
    const full = hasScheme || port !== "" ? host : isHome ? `${host}:${usual}` : host
    // A name out in the world without a port is a proxy's, and those want https.
    const scheme = hasScheme ? protocol : isHome || port !== "" ? "http:" : "https:"
    return Option.some(`${scheme}//${full}${path}`)
  })
}

/** On the computer that the browser runs on, which even a page on https may call over http. */
export const isNextDoor = (address: string): boolean =>
  /^http:\/\/(localhost|127(\.\d+){3}|\[::1\]|[^/:]+\.localhost)(:|\/|$)/.test(address)

/** In the network that the browser is in, if the address says so: a number that no computer outside has, or a name of `.local`. */
export const isNearby = (address: string): boolean =>
  /^https?:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[f[cde]|[^/:]+\.local(:|\/|$))/.test(address)

/** As people write it down. */
export const shortOf = (address: string): string => String.replace(address, /^http:\/\//, "")
