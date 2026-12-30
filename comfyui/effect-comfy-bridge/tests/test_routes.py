"""The routes on a real aiohttp server, without ComfyUI."""

import asyncio
import weakref
from contextlib import asynccontextmanager
from io import BytesIO

import pytest
import torch
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

from bridge import describe, pictures
from bridge.idle import Idle
from bridge.routes import COUNT, KEY, MAX_STEPS, add_routes
from bridge.sessions import MAX_NAME, Sessions
from bridge.version import PROTOCOL, VERSION
from bridge.watching import Watching


@asynccontextmanager
async def serving(sessions, idle=None, watching=None):
    routes = web.RouteTableDef()
    add_routes(routes, sessions, idle, watching)
    app = web.Application()
    app.add_routes(routes)
    async with TestClient(TestServer(app)) as client:
        yield client


async def ask(client, path, key="", status=200, **body):
    async with client.post(f"/effect_comfy/{path}", json=body, headers={KEY: key}) as answer:
        assert answer.status == status, await answer.text()
        assert answer.headers["Cache-Control"] == "no-store"
        found = await answer.json()
        return found if status == 200 else found["error"]["type"]


def run(test):
    """Runs `test(client, sessions, key)` with one session open."""

    async def main():
        sessions = Sessions()
        async with serving(sessions) as client:
            opened = await ask(client, "sessions/open", protocol=PROTOCOL, lease=60)
            await test(client, sessions, opened["key"])

    asyncio.run(main())


def test_greeting():
    async def greetings(idle):
        async with serving(Sessions(), idle) as client:
            first = await ask(client, "greet")
            if idle is not None:
                idle.stopping = True
            return first, await ask(client, "greet")

    said = {"version": VERSION, "protocol": PROTOCOL, "watches": False}
    # One that a person started goes on whatever happens.
    always = {**said, "onDemand": False, "stays": True}
    assert asyncio.run(greetings(None)) == (always, always)
    on_demand = {**said, "onDemand": True, "stays": True}
    assert asyncio.run(greetings(Idle(60, 600))) == (on_demand, {**on_demand, "stays": False})


def test_opening():
    async def test(client, sessions, key):
        opened = await ask(client, "sessions/open", protocol=PROTOCOL, lease=1)
        assert (opened["version"], opened["protocol"], opened["lease"]) == (VERSION, PROTOCOL, 10)
        assert await ask(client, "sessions/open", status=409, protocol=PROTOCOL + 1, lease=60) == "wrong_protocol"
        for lease in (None, "60", True):
            assert await ask(client, "sessions/open", status=400, protocol=PROTOCOL, lease=lease) == "bad_request"

    run(test)


def test_a_web_page_is_not_answered():
    async def test(client, sessions, key):
        for header in ({"Origin": "http://localhost:8188"}, {"Origin": "null"}, {"Sec-Fetch-Site": "same-origin"}):
            async with client.post("/effect_comfy/sessions/renew", headers={KEY: key, **header}) as answer:
                assert answer.status == 403

    run(test)


def test_every_route_wants_the_key():
    async def test(client, sessions, key):
        sessions.give(key, "x", [torch.zeros(1, 1, 1, 3)])
        for path, body in (
            ("sessions/renew", {}),
            ("steps/collect", {"step": "s"}),
            ("values/describe", {"value": "x"}),
            ("values/release", {"values": ["x"]}),
            ("pictures/read", {"value": "x", "index": 0}),
            ("pictures/give?type=IMAGE&value=y", {}),
        ):
            for wrong in ("", "guess"):
                assert await ask(client, path, wrong, 401, **body) == "unknown_session"
        assert (await ask(client, "values/describe", key, value="x"))["items"][0]["shape"] == [1, 1, 1, 3]

    run(test)


def test_what_a_run_did_is_told_without_a_key():
    watching = Watching()
    watching.begin("p")
    watching.start("p", "3", None, None, [])
    watching.end("p", None, [])

    async def main():
        async with serving(Sessions(), watching=watching) as client:
            assert (await ask(client, "greet"))["watches"] is True
            found = await ask(client, "runs/look", prompt="p")
            assert (found["addOn"], found["state"], list(found["nodes"])) == (VERSION, "ended", ["3"])
            assert (await ask(client, "runs/look", prompt="q"))["state"] == "unknown"
            assert await ask(client, "runs/look", status=400, prompt=3) == "bad_request"
            async with client.post("/effect_comfy/runs/look", json={"prompt": "p"}, headers={"Origin": "null"}) as no:
                assert no.status == 403
        async with serving(Sessions()) as client:
            assert await ask(client, "runs/look", prompt="p") == {"addOn": VERSION, "state": "unknown"}

    asyncio.run(main())


def test_a_picture_goes_in_and_out():
    async def test(client, sessions, key):
        file = BytesIO()
        Image.new("RGB", (3, 2), (10, 20, 30)).save(file, "PNG")
        url = "/effect_comfy/pictures/give?type=IMAGE&value=mine"
        async with client.post(url, data=file.getvalue(), headers={KEY: key}) as answer:
            assert await answer.json() == {"shape": [1, 2, 3, 3]}
        body = {"value": "mine", "index": 0}
        async with client.post("/effect_comfy/pictures/read", json=body, headers={KEY: key}) as answer:
            assert (answer.content_type, answer.headers[COUNT]) == ("image/png", "1")
            assert Image.open(BytesIO(await answer.read())).getpixel((0, 0)) == (10, 20, 30)
        assert await ask(client, "pictures/read", key, 415, value="mine", index=1) == "not_a_picture"
        assert await ask(client, "pictures/read", key, 404, value="other", index=0) == "unknown_value"
        assert await ask(client, "pictures/give?type=MODEL&value=y", key, 400) == "bad_request"
        assert await ask(client, "pictures/give?type=IMAGE&value=a.b", key, 415) == "not_a_picture"

    run(test)


def test_what_a_step_can_be():
    async def test(client, sessions, key):
        async def collect(step):
            found = await ask(client, "steps/collect", key, step=step)
            return found["arrived"], found["finished"], found["closed"], found["values"]

        def prompt(step):
            return {"1": {"class_type": "EffectComfyStep", "inputs": {"step": step}}}

        assert await collect("s") == (False, False, False, {})
        ticket = {"effect_comfy": {"key": key, "step": "s"}}
        admitted = sessions.admit({"prompt": prompt("s"), "extra_data": ticket})["prompt"]
        assert await collect("s") == (True, False, False, {})
        sessions.keep("s", "0.0", [torch.zeros(1), 3], admitted)
        sessions.finish("s", admitted)
        items = [{"kind": "other", "type": "torch.Tensor"}, {"kind": "integer", "integer": "3"}]
        assert await collect("s") == (True, True, False, {"0.0": {"items": items, "more": 0}})
        await ask(client, "values/release", key, steps=["s"])
        assert await collect("s") == (True, True, True, {})

    run(test)


def test_bodies_that_are_wrong():
    async def test(client, sessions, key):
        for body in (b"", b"[]", b"{", b"\xff"):
            async with client.post("/effect_comfy/steps/collect", data=body, headers={KEY: key}) as answer:
                assert answer.status == 400
        assert await ask(client, "values/release", key, 400, values="x") == "bad_request"
        assert await ask(client, "pictures/read", key, 400, value="x", index=True) == "bad_request"

    run(test)


def test_giving_up_steps_has_limits():
    async def test(client, sessions, key):
        for steps in (["s"] * (MAX_STEPS + 1), ["s" * (MAX_NAME + 1)], [""]):
            assert await ask(client, "values/release", key, 400, steps=steps) == "bad_request"
        assert list(sessions._owners) == []
        await ask(client, "values/release", key, steps=["s" * MAX_NAME] * MAX_STEPS)
        assert len(sessions._owners) == 1

    run(test)


@pytest.mark.parametrize(
    ("path", "body", "status"),
    [
        ("values/describe", {"value": "x"}, 200),
        ("pictures/read", {"value": "x", "index": 0}, 200),
        ("pictures/read", {"value": "x", "index": 9}, 415),
    ],
)
def test_a_value_being_looked_at_is_freed_by_the_worker_too(monkeypatch, path, body, status):
    """The session ends, and the worker passes, while the look still has the value."""

    async def test(client, sessions, key):
        value = torch.zeros(1, 1, 1, 3)
        freed = weakref.ref(value)
        sessions.give(key, "x", [value])
        del value

        def meanwhile(look):
            def slow(*arguments):
                sessions.close(key)
                sessions.leaving.empty()
                return look(*arguments)

            return slow

        monkeypatch.setattr("bridge.describe.describe", meanwhile(describe.describe))
        monkeypatch.setattr("bridge.pictures.read", meanwhile(pictures.read))
        async with client.post(f"/effect_comfy/{path}", json=body, headers={KEY: key}) as answer:
            assert answer.status == status
        assert freed() is not None
        sessions.leaving.empty()
        assert freed() is None

    run(test)


def test_the_sweep_frees_the_session_that_runs_out_first(monkeypatch):
    monkeypatch.setattr("bridge.sessions.MIN_LEASE", 0.1)

    async def test(client, sessions, key):
        # `key` has a minute left when this one opens.
        short = await ask(client, "sessions/open", protocol=PROTOCOL, lease=0.1)
        assert len(sessions._sessions) == 2
        await asyncio.sleep(1.5)
        assert list(sessions._sessions) == [key]
        assert await ask(client, "sessions/renew", short["key"], 401) == "unknown_session"

    run(test)
