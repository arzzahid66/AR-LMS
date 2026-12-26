"""Fake push service. 443: the push endpoint. 8080: the test's view of what arrived."""
import base64, json, ssl, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
log, hits, lock = [], {}, threading.Lock()

class Push(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length", 0)))
        with lock:
            n = hits[self.path] = hits.get(self.path, 0) + 1
        status = 201
        if "gone404" in self.path: status = 404
        elif "gone410" in self.path: status = 410
        elif "flaky" in self.path and n <= 2: status = 503
        elif "down" in self.path: status = 503
        elif "redirect" in self.path: status = 302
        if "slow" in self.path: time.sleep(2)
        with lock:
            log.append({"path": self.path, "at": time.time(), "status": status,
                        "headers": {k.lower(): v for k, v in self.headers.items()},
                        "body": base64.b64encode(body).decode()})
        self.send_response(status)
        if status == 302: self.send_header("Location", "https://example.invalid/")
        self.send_header("content-length", "0")
        self.end_headers()
    def log_message(self, *a): pass

class Ctl(BaseHTTPRequestHandler):
    def do_GET(self):
        with lock:
            out = json.dumps(log).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)
    def log_message(self, *a): pass

ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain("/out/cert.pem", "/out/key.pem")
push = ThreadingHTTPServer(("", 443), Push)
push.socket = ctx.wrap_socket(push.socket, server_side=True)
threading.Thread(target=push.serve_forever, daemon=True).start()
ThreadingHTTPServer(("", 8080), Ctl).serve_forever()
