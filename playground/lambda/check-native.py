"""Exercise the shipped bootstrap with Function URL v2 events and the streaming Runtime API."""
import argparse
import hashlib
import json
import os
import queue
import re
import subprocess
import tempfile
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urljoin


class RuntimeAPI(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def reply(self, status, body=b"", headers=None):
        self.send_response(status)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        assert self.path == "/2018-06-01/runtime/invocation/next", self.path
        event = self.server.events.get()
        if event is None:
            return
        self.reply(200, json.dumps(event).encode(), {
            "Lambda-Runtime-Aws-Request-Id": event["requestContext"]["requestId"],
            "Lambda-Runtime-Deadline-Ms": str(int(time.time() * 1000) + 120000),
            "Content-Type": "application/json",
        })

    def do_POST(self):
        assert self.headers["Lambda-Runtime-Function-Response-Mode"] == "streaming"
        assert self.headers["Content-Type"] == "application/vnd.awslambda.http-integration-response"
        assert "chunked" in self.headers["Transfer-Encoding"].lower()
        payload = bytearray()
        while True:
            length = int(self.rfile.readline().split(b";")[0].strip(), 16)
            if not length:
                while self.rfile.readline().strip():
                    pass
                break
            payload.extend(self.rfile.read(length))
            assert self.rfile.read(2) == b"\r\n"
        prelude, data = payload.split(b"\0" * 8, 1)
        self.server.results.put((self.path, json.loads(prelude), data))
        self.reply(202)


def check(command, directory, site, live_firmware):
    with ThreadingHTTPServer(("127.0.0.1", 0), RuntimeAPI) as api:
        api.events, api.results = queue.Queue(), queue.Queue()
        thread = threading.Thread(target=api.serve_forever, daemon=True)
        thread.start()
        env = dict(os.environ, AWS_LAMBDA_FUNCTION_NAME="retro-check", SWS_LAMBDA_INVOKE_MODE="RESPONSE_STREAM",
                   AWS_LAMBDA_RUNTIME_API=f"127.0.0.1:{api.server_port}", LAMBDA_TASK_ROOT=directory)
        process = subprocess.Popen(command, env=env, cwd=directory)

        def invoke(path, method="GET", timeout=20):
            request_id = str(time.monotonic_ns())
            event = {"version": "2.0", "rawPath": path, "rawQueryString": "", "headers": {"host": "play.test"},
                     "requestContext": {"domainName": "play.test", "requestId": request_id,
                                        "http": {"method": method, "path": path, "sourceIp": "127.0.0.1"}}}
            if method == "POST":
                event["body"] = "unsupported"
            api.events.put(event)
            try:
                route, prelude, data = api.results.get(timeout=timeout)
            except queue.Empty:
                raise AssertionError(f"No response for {method} {path}, bootstrap exit={process.poll()}") from None
            assert route == f"/2018-06-01/runtime/invocation/{request_id}/response", route
            return prelude["statusCode"], {k.lower(): v for k, v in prelude["headers"].items()}, data

        try:
            status, headers, html = invoke("/")
            assert status == 200 and headers["content-type"].startswith("text/html")
            assert html == (site / "index.html").read_bytes(), "Unexpected Playground entry page"
            links = re.findall(r'(?:src|href)="([^"]+)"', html.decode())
            assets = {urljoin("/", link) for link in links}
            assert any(link.endswith(".js") for link in assets) and any(link.endswith(".css") for link in assets)
            assert assets and all((site / link.lstrip("/")).is_file() for link in assets)
            files = sorted(p for p in site.rglob("*") if p.is_file())
            assert any("worker-" in p.name for p in files)
            mime = {".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm",
                    ".html": "text/html", ".svg": "image/svg+xml", ".json": "application/json"}
            for file in files:
                path = "/" + file.relative_to(site).as_posix()
                status, headers, body = invoke(path)
                assert status == 200 and body == file.read_bytes(), path
                if file.suffix in mime:
                    assert headers["content-type"].split(";")[0] == mime[file.suffix], (path, headers)
            assert invoke("/engine/arm.wasm")[2].startswith(b"\0asm")
            status, headers, body = invoke("/engine/arm.wasm", "HEAD")
            assert status == 200 and headers["content-type"] == "application/wasm" and not body
            for path in ["/missing.js", "/firmware/rm303/1", "/firmware-library/bad.zip", "/hd-library/bad.bin"]:
                assert invoke(path)[0] == 404, path
            status, headers, _ = invoke("/", "POST")
            assert status == 405 and headers["allow"] == "GET, HEAD"
            print(f"Verified {len(files)} embedded resources and Function URL response streaming", flush=True)
            if live_firmware:
                status, _, body = invoke("/firmware-library/rm303.json", timeout=90)
                assert status == 200, status
                manifest = json.loads(body)
                status, headers, body = invoke("/firmware-library/" + manifest["sha256"] + ".zip", timeout=150)
                assert status == 200 and headers["content-type"] == "application/zip"
                assert len(body) == manifest["bytes"] and len(body) > 6 * 1024 * 1024
                assert hashlib.sha256(body).hexdigest() == manifest["sha256"]
                print(f"Verified RM-303 {manifest['version']}, {len(body)} bytes, SHA-256 {manifest['sha256']}")
        finally:
            process.terminate()
            process.wait(timeout=10)
            api.events.put(None)
            api.shutdown()
            thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("site", type=Path, help="Vite build output used to compile the native image")
    parser.add_argument("--live-firmware", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory, zipfile.ZipFile(args.archive) as archive:
        info = archive.getinfo("bootstrap")
        assert info.external_attr >> 16 & 0o111
        binary = Path(archive.extract(info, directory))
        binary.chmod(0o755)
        header = subprocess.check_output(["readelf", "-h", binary], text=True)
        assert "X86-64" in header, header
        versions = subprocess.check_output(["readelf", "--version-info", binary], text=True)
        assert all((int(major), int(minor)) <= (2, 34)
                   for major, minor in re.findall(r"GLIBC_(\d+)\.(\d+)", versions))
        check([binary], directory, args.site.resolve(), args.live_firmware)
