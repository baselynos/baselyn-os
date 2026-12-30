"""Only the upstream model is a fixture. Hermes itself runs its normal gateway and session API."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import time
import sys

port = int(sys.argv[1]) if len(sys.argv) > 1 else 18090


class Model(BaseHTTPRequestHandler):
    def respond(self, body, stream=False):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if stream else "application/json")
        self.end_headers()
        self.wfile.write(body.encode() if stream else json.dumps(body).encode())

    def do_GET(self):
        self.respond({"object": "list", "data": [{"id": "local-test", "object": "model"}]})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        answer = {"role": "assistant", "content": "Welcome from the local model."}
        if port == 18091:
            answer["content"] += " Second profile."
        done = "stop"
        last = body["messages"][-1] if body.get("messages") else {}
        # One request makes the model use a tool: the OS's own note tool, through Hermes' tool search or by itself.
        names = [t["function"]["name"] for t in body.get("tools") or []]
        note = next((n for n in names if n.endswith("bwos_jot_add")), None)
        if last.get("role") == "user" and "Note this down" in json.dumps(last) and (note or "tool_call" in names):
            say = {"text": "Call the supplier"}
            call = {"name": note, "arguments": json.dumps(say)} if note else {
                "name": "tool_call",
                "arguments": json.dumps({"calls": [{"name": "mcp__baselyn__bwos_jot_add", "arguments": say}]})}
            answer = {"role": "assistant", "content": None,
                      "tool_calls": [{"index": 0, "id": "call_note", "type": "function", "function": call}]}
            done = "tool_calls"
        meta = {"id": "chatcmpl-test", "model": "local-test", "created": int(time.time())}
        if body.get("stream"):
            chunks = [{"index": 0, "delta": answer, "finish_reason": None},
                      {"index": 0, "delta": {}, "finish_reason": done}]
            self.respond("".join("data: " + json.dumps(dict(meta, object="chat.completion.chunk", choices=[c]))
                                 + "\n\n" for c in chunks) + "data: [DONE]\n\n", True)
        else:
            self.respond(dict(meta, object="chat.completion",
                              choices=[{"index": 0, "message": answer, "finish_reason": done}],
                              usage={"prompt_tokens": 5, "completion_tokens": 5, "total_tokens": 10}))


ThreadingHTTPServer(("127.0.0.1", port), Model).serve_forever()
