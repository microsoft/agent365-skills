"""Run with the generated project's Python: smoke_python_host.py <fresh scaffold directory>."""

import asyncio
import os
from pathlib import Path
import sys
from unittest.mock import patch
from uuid import uuid4

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from microsoft_agents.activity import Activity, ResourceResponse
from microsoft_agents.hosting.core import TurnContext


async def smoke():
    sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
    requests = []

    async def complete(request):
        requests.append(await request.json())
        return web.json_response({
            "id": "test", "object": "chat.completion", "created": 1, "model": "test",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": "mock reply"},
                         "finish_reason": "stop"}],
        })

    model = web.Application()
    model.router.add_post("/{path:.*}/chat/completions", complete)
    async with TestServer(model) as provider:
        settings = {
            "AZURE_OPENAI_ENDPOINT": str(provider.make_url("/")), "AZURE_OPENAI_API_KEY": "test",
            "AZURE_OPENAI_DEPLOYMENT": "test", "AUTH_HANDLER_NAME": "",
            "CONNECTIONS__SERVICE_CONNECTION__SETTINGS__CLIENTID": str(uuid4()),
            "CONNECTIONS__SERVICE_CONNECTION__SETTINGS__TENANTID": str(uuid4()),
            "CONNECTIONS__SERVICE_CONNECTION__SETTINGS__CLIENTSECRET": "test",
            "AGENTAPPLICATION__USERAUTHORIZATION__HANDLERS__TEST__SETTINGS__TYPE": "AgenticUserAuthorization",
        }
        with patch.dict(os.environ, settings):
            from agent import MyAgent
            from host_agent_server import GenericAgentHost

            host = GenericAgentHost(MyAgent())
            async with TestClient(TestServer(host.create_app())) as client:
                from microsoft_agents.hosting.core import AgenticUserAuthorization

                assert isinstance(host.agent_app.auth._resolve_handler("TEST"), AgenticUserAuthorization)
                health = await client.get("/api/health")
                assert health.status == 200 and (await health.json())["status"] == "healthy"
                assert (await client.post("/api/messages", json={"type": "message"})).status == 401

                activity = Activity.model_validate({
                    "type": "message", "id": "turn", "text": "ping", "channelId": "msteams",
                    "from": {"id": "user", "name": "Ada"}, "recipient": {"id": "agent"},
                    "conversation": {"id": "test"}, "serviceUrl": "https://channel.invalid",
                })
                replies = []

                async def deliver(context, activities):
                    replies.extend(a.text for a in activities if a.type == "message")
                    return [ResourceResponse(id="reply") for _ in activities]

                with patch.object(host._adapter, "send_activities", side_effect=deliver):
                    await host.agent_app.on_turn(TurnContext(host._adapter, activity))
                assert replies[-1:] == ["mock reply"], replies
                assert len(requests) == 1
                messages = requests[0]["messages"]
                assert messages[-1]["content"] == "ping"
                assert any("Ada" in str(m["content"]) for m in messages[:-1])


if __name__ == "__main__":
    asyncio.run(smoke())
