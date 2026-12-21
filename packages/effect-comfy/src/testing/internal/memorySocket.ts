/**
 * A WebSocket connection held in memory: two ends that pass each other what
 * they send, for the fake ComfyUI that runs with no server.
 *
 * Each end starts open, as a WebSocket is once its handshake is done. What
 * one end sends reaches the other later, never during `send`, and in the
 * order it was sent, as over a network. An end holds what reaches it until
 * something listens for its messages: the fake can write before the client's
 * `Socket` adds its listeners, which a real handshake would have made wait. An
 * end that listens only for the close hears it all the same, and loses the
 * messages before it, as a WebSocket loses what nothing listens for.
 * `close` closes both ends, each with a `close` event that comes after the
 * messages sent before it.
 */
import { Array, Predicate } from "effect"
import type { Scheduler } from "effect"
import type { Socket } from "effect/socket"

type EventType = "open" | "message" | "error" | "close"

interface Listening {
  readonly type: EventType
  readonly listener: (event: Socket.WebSocketEvent) => void
  readonly once: boolean
}

// The `readyState` values of the WebSocket API.
const open = 1
const closing = 2
const closed = 3

interface End {
  readyState: number
  listening: ReadonlyArray<Listening>
  /** What reached this end and no listener has had yet. */
  inbox: ReadonlyArray<Socket.WebSocketEvent>
  /** Whether a delivery of the inbox is due. */
  due: boolean
}

const makeEnd = (): End => ({ readyState: open, listening: [], inbox: [], due: false })

const hears = (end: End, type: EventType) => Array.some(end.listening, (entry) => entry.type === type)

// Whether an end has something in its inbox to deliver now: anything, once it
// listens for messages, or a close it listens for.
const deliverable = (end: End) =>
  Array.isReadonlyArrayNonEmpty(end.inbox) &&
  (hears(end, "message") || (hears(end, "close") && Array.some(end.inbox, (event) => event.type === "close")))

// Calls the listeners of the event's type, forgetting those added `once`
// before it calls them.
const dispatch = (end: End, event: Socket.WebSocketEvent) => {
  const listeners = Array.filter(end.listening, (entry) => entry.type === event.type)
  end.listening = Array.filter(end.listening, (entry) => !(entry.once && entry.type === event.type))
  Array.forEach(listeners, (entry) => entry.listener(event))
}

// Hands an end's inbox to its listeners, in order, while something listens
// for it: a listener may stop listening, or close the socket, as an event
// reaches it.
const deliver = (end: End) => {
  end.due = false
  while (deliverable(end) && Array.isReadonlyArrayNonEmpty(end.inbox)) {
    const event = Array.headNonEmpty(end.inbox)
    end.inbox = Array.tailNonEmpty(end.inbox)
    if (event.type === "close") {
      end.readyState = closed
    }
    dispatch(end, event)
  }
}

/**
 * Two connected ends: the client's, and the server's. Each delivers what
 * reaches it through `dispatcher`.
 */
export const pair = (
  dispatcher: Scheduler.SchedulerDispatcher
): readonly [client: Socket.WebSocketLike, server: Socket.WebSocketLike] => {
  const schedule = (end: End) => {
    if (!end.due && deliverable(end)) {
      end.due = true
      dispatcher.scheduleTask(() => deliver(end), 0)
    }
  }

  const post = (end: End, event: Socket.WebSocketEvent) => {
    end.inbox = Array.append(end.inbox, event)
    schedule(end)
  }

  const socket = (self: End, peer: End): Socket.WebSocketLike => ({
    get readyState() {
      return self.readyState
    },
    addEventListener: (type, listener, options) => {
      self.listening = Array.append(self.listening, { type, listener, once: options?.once === true })
      schedule(self)
    },
    removeEventListener: (type, listener) => {
      self.listening = Array.filter(self.listening, (entry) => !(entry.type === type && entry.listener === listener))
    },
    // As a WebSocket does, an end that is closing or closed sends nothing. A
    // binary message arrives as an `ArrayBuffer` of its own, as one does for
    // `binaryType = "arraybuffer"`.
    send: (data) => {
      if (self.readyState === open) {
        post(peer, { type: "message", data: Predicate.isString(data) ? data : data.slice().buffer })
      }
    },
    // A close without a code reaches both ends as 1005, "no status received".
    close: (code = 1005, reason = "") => {
      if (self.readyState === open) {
        self.readyState = closing
        peer.readyState = closing
        post(self, { type: "close", code, reason })
        post(peer, { type: "close", code, reason })
      }
    }
  })

  const client = makeEnd()
  const server = makeEnd()
  return [socket(client, server), socket(server, client)]
}
