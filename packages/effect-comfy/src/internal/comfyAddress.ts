/**
 * Where a ComfyUI is, read from the URL a user writes: the address its HTTP
 * requests and its WebSocket go to, and the login the URL may hold.
 */
import { Option, pipe, Record, Schema, String } from "effect"
import { Base64 } from "effect/encoding"
import { Headers, Url } from "effect/http"

export interface ComfyAddress {
  /**
   * The `http:` or `https:` address, without a login, a query or a fragment. A
   * request's path goes after its path.
   */
  readonly root: URL
  /** The login the URL held, as the header that sends it, if it held one. */
  readonly login: Headers.Headers
}

// A ws: or wss: address names the same server, but no HTTP client sends a
// request to one, so requests go to its http: or https: twin; any other scheme
// reaches no ComfyUI at all.
const httpProtocols: Record.ReadonlyRecord<string, string> = {
  "http:": "http:",
  "https:": "https:",
  "ws:": "http:",
  "wss:": "https:"
}

const decodeUriComponent = Schema.decodeOption(Schema.StringFromUriComponent)

// A URL percent-encodes a login, but keeps a `%` that encodes nothing as it is.
const decoded = (part: string): string => Option.getOrElse(decodeUriComponent(part), () => part)

// `fetch` refuses a URL that holds a login, and other clients drop it, so it
// goes in the header that a browser makes of one.
const loginOf = ({ password, username }: URL): Headers.Headers =>
  username === "" && password === ""
    ? Headers.empty
    : Headers.fromInput({ authorization: `Basic ${Base64.encode(`${decoded(username)}:${decoded(password)}`)}` })

/** A URL without the login it may hold, and that login as the header that sends it. */
export const splitLogin = (url: URL) => ({
  url: pipe(url, Url.setUsername(""), Url.setPassword("")),
  login: loginOf(url)
})

/** Reads a ComfyUI's address, or `None` for a URL whose scheme reaches none. */
export const fromUrl = (url: URL): Option.Option<ComfyAddress> =>
  Option.map(Record.get(httpProtocols, url.protocol), (protocol) => {
    const { login, url: address } = splitLogin(url)
    return { root: pipe(address, Url.setProtocol(protocol), Url.setSearch(""), Url.setHash("")), login }
  })

const trimSlash = String.replace(/\/+$/, "")

/** What goes before the path of each request. */
export const requestBase = (root: URL): string => trimSlash(root.href)

/** The address of a client's WebSocket. */
export const webSocketUrl = (root: URL, clientId: string): string =>
  pipe(
    root,
    Url.setProtocol(root.protocol === "https:" ? "wss:" : "ws:"),
    // Set as the path: resolved against the base instead, a path that starts
    // with `//` would name another host.
    Url.setPathname(`${trimSlash(root.pathname)}/ws`),
    Url.setUrlParams({ clientId })
  ).href
