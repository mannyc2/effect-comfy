"""What a program asks of the add-on, over HTTP.

Every route is a POST under /effect_comfy, and ComfyUI serves each one under
/api/effect_comfy too. `sessions/open` gives a key, and all others but `runs/look`
want it in the `X-Effect-Comfy-Key` header. It is in a header because proxies and
ComfyUI write URLs in their logs.

A caller names only things its own session holds. No route takes a path, a class
or any code, and none writes a file.

`runs/look` tells what a prompt did inside ComfyUI, to whoever has the prompt's id.
ComfyUI's own /history gives the same callers all prompts, with their texts and
results. What this tells has neither.
"""

import asyncio
import json
import math
from collections.abc import Awaitable, Callable
from typing import Any

from aiohttp import web

from . import describe, pictures
from .idle import Idle
from .sessions import MAX_NAME, Sessions, TooManySessions, UnknownSession, UnknownValue
from .version import PROTOCOL, VERSION
from .watching import Watching

PREFIX = "/effect_comfy"
KEY = "X-Effect-Comfy-Key"
COUNT = "X-Effect-Comfy-Count"

# A step that gives more values than this for one output is looked at in part.
MAX_ITEMS = 1000

# How many steps one call gives up. The library gives up one: a name that never
# comes with a prompt is kept too, so that the prompt is turned away when it does.
MAX_STEPS = 100

# How long an answer waits for what a prompt's close look saw to be read, in seconds. Who asks at the end of a run
# waits a second for all the notes together.
PATIENCE = 0.7

Handler = Callable[[web.Request], Awaitable[web.Response]]


class Refused(Exception):
    def __init__(self, status: int, kind: str, message: str, **more: Any):
        self.status, self.kind, self.message, self.more = status, kind, message, more


def _answer(body: Any, status: int = 200) -> web.Response:
    return web.json_response(body, status=status, headers={"Cache-Control": "no-store"})


def _refusal(refused: Refused) -> web.Response:
    return _answer({"error": {"type": refused.kind, "message": refused.message, **refused.more}}, refused.status)


def _guarded(handler: Handler) -> Handler:
    async def answer(request: web.Request) -> web.Response:
        try:
            # A browser sends these with every POST, whatever the page wants, and
            # no program needs them. ComfyUI's own check lets a page through when
            # its server allows other origins, or when a hostile site's name
            # leads to this machine.
            if "Origin" in request.headers or "Sec-Fetch-Site" in request.headers:
                raise Refused(403, "browser", "The effect-comfy add-on does not answer web pages.")
            return await handler(request)
        except Refused as refused:
            return _refusal(refused)
        except UnknownSession:
            return _refusal(Refused(401, "unknown_session", "No open session has this key."))
        except UnknownValue:
            return _refusal(Refused(404, "unknown_value", "The session holds no such value."))
        except TooManySessions:
            return _refusal(Refused(503, "too_many_sessions", "Too many sessions are open on this ComfyUI."))
        except pictures.NotAPicture as error:
            return _refusal(Refused(415, "not_a_picture", str(error)))

    return answer


async def _body(request: web.Request) -> dict:
    try:
        body = json.loads(await request.read())
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise Refused(400, "bad_request", "The body is not a JSON object.")
    return body


def _bad(what: str) -> Refused:
    return Refused(400, "bad_request", f"`{what}` is missing or of the wrong type.")


def _text(body: dict, name: str) -> str:
    value = body.get(name)
    if not isinstance(value, str):
        raise _bad(name)
    return value


def _texts(body: dict, name: str) -> list[str]:
    value = body.get(name, [])
    if not isinstance(value, list) or not all(isinstance(each, str) for each in value):
        raise _bad(name)
    return value


def _steps(body: dict) -> list[str]:
    names = _texts(body, "steps")
    if len(names) > MAX_STEPS or not all(0 < len(name) <= MAX_NAME for name in names):
        raise Refused(400, "bad_request", f"`steps` takes {MAX_STEPS} names, of 1 to {MAX_NAME} characters each.")
    return names


def _key(request: web.Request) -> str:
    return request.headers.get(KEY, "")


def _some(values: list[Any], look: Callable[[Any], dict]) -> dict:
    return {"items": [look(value) for value in values[:MAX_ITEMS]], "more": max(0, len(values) - MAX_ITEMS)}


async def _aside(work: Callable[..., Any], *arguments: Any) -> Any:
    """Off the event loop, which has ComfyUI's other requests to answer."""
    return await asyncio.get_running_loop().run_in_executor(None, work, *arguments)


class Sweeper:
    """Closes sessions whose program is gone. While none is open it does nothing."""

    def __init__(self, sessions: Sessions):
        self._sessions = sessions
        self._running: asyncio.Task | None = None

    def start(self) -> None:
        """Looks again from now on: the session just opened may be the next to run out."""
        if self._running is not None:
            self._running.cancel()
        self._running = asyncio.get_running_loop().create_task(self._sweep())

    async def _sweep(self) -> None:
        while (wait := self._sessions.expire()) is not None:
            await asyncio.sleep(max(wait, 1.0))


def add_routes(
    routes: web.RouteTableDef, sessions: Sessions, idle: Idle | None = None, watching: Watching | None = None
) -> None:
    sweeper = Sweeper(sessions)

    def post(path: str) -> Callable[[Handler], Handler]:
        def add(handler: Handler) -> Handler:
            return routes.post(f"{PREFIX}/{path}")(_guarded(handler))

        return add

    @post("greet")
    async def greet(_request: web.Request) -> web.Response:
        """Says that a program is about to use this ComfyUI, and asks whether it stays."""
        stays = idle is None or idle.greet()
        about = {"version": VERSION, "protocol": PROTOCOL, "onDemand": idle is not None, "stays": stays}
        return _answer({**about, "watches": watching is not None})

    @post("runs/look")
    async def look(request: web.Request) -> web.Response:
        """What a prompt has done so far. ComfyUI tells anyone who asks as much of its prompts, so this wants no key."""
        prompt = _text(await _body(request), "prompt")
        if watching is None:
            return _answer({"addOn": VERSION, "state": "unknown"})

        def told() -> str:
            watching.wait(prompt, PATIENCE)
            return json.dumps({"addOn": VERSION, **watching.look(prompt)})

        found = await _aside(told)
        return web.Response(text=found, content_type="application/json", headers={"Cache-Control": "no-store"})

    @post("sessions/open")
    async def open_session(request: web.Request) -> web.Response:
        body = await _body(request)
        if body.get("protocol") != PROTOCOL:
            raise Refused(
                409,
                "wrong_protocol",
                f"This add-on is version {VERSION} and speaks protocol {PROTOCOL}.",
                version=VERSION,
                protocol=PROTOCOL,
            )
        lease = body.get("lease")
        if isinstance(lease, bool) or not isinstance(lease, (int, float)) or not math.isfinite(lease):
            raise _bad("lease")
        session = sessions.open(lease)
        sweeper.start()
        return _answer({"version": VERSION, "protocol": PROTOCOL, "key": session.key, "lease": session.lease})

    @post("sessions/renew")
    async def renew(request: web.Request) -> web.Response:
        sessions.renew(_key(request))
        return _answer({})

    @post("sessions/close")
    async def close(request: web.Request) -> web.Response:
        sessions.close(_key(request))
        return _answer({})

    @post("steps/collect")
    async def collect(request: web.Request) -> web.Response:
        found = sessions.collect(_key(request), _text(await _body(request), "step"))
        if found is None:
            return _answer({"arrived": False, "finished": False, "closed": False, "values": {}})

        def look(kept: dict[str, list[Any]]) -> dict:
            return {slot: _some(values, describe.summarize) for slot, values in kept.items()}

        state = {"arrived": True, "finished": found.finished, "closed": found.closed}
        return _answer({**state, "values": await _aside(sessions.leaving.after, look, found.values)})

    @post("values/describe")
    async def describe_value(request: web.Request) -> web.Response:
        held = [sessions.value(_key(request), _text(await _body(request), "value"))]
        return _answer(await _aside(sessions.leaving.after, lambda held: _some(held[0], describe.describe), held))

    @post("values/release")
    async def release(request: web.Request) -> web.Response:
        body = await _body(request)
        sessions.release(_key(request), _texts(body, "values"), _steps(body))
        return _answer({})

    @post("pictures/read")
    async def read_picture(request: web.Request) -> web.Response:
        body = await _body(request)
        index = body.get("index")
        if isinstance(index, bool) or not isinstance(index, int):
            raise _bad("index")
        held = [sessions.value(_key(request), _text(body, "value"))]
        png, count = await _aside(sessions.leaving.after, lambda held: pictures.read(held[0], index), held)
        headers = {"Cache-Control": "no-store", COUNT: str(count)}
        return web.Response(body=png, content_type="image/png", headers=headers)

    @post("pictures/give")
    async def give_picture(request: web.Request) -> web.Response:
        key = _key(request)
        # Before the body, so that a stranger's file is not read.
        sessions.renew(key)
        kind = request.query.get("type")
        if kind not in ("IMAGE", "MASK"):
            raise _bad("type")
        value = request.query.get("value")
        if value is None:
            raise _bad("value")
        picture = await _aside(pictures.give, kind, await request.read())
        try:
            sessions.give(key, value, [picture])
        except ValueError as error:
            raise _bad("value") from error
        return _answer({"shape": list(picture.shape)})
