"""Run the shipped AL2023 executable and exercise embedded Playground resources."""
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

with tempfile.TemporaryDirectory() as directory, zipfile.ZipFile(sys.argv[1]) as archive:
    info = archive.getinfo("bootstrap")
    assert info.external_attr >> 16 & 0o111, "Lambda bootstrap needs execute permission"
    binary = Path(archive.extract(info, directory))
    binary.chmod(0o755)
    header = subprocess.check_output(["readelf", "-h", binary], text=True)
    assert "X86-64" in header, header
    versions = subprocess.check_output(["readelf", "--version-info", binary], text=True)
    assert all((int(major), int(minor)) <= (2, 34)
               for major, minor in re.findall(r"GLIBC_(\d+)\.(\d+)", versions))

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = subprocess.Popen([binary, str(port)], cwd=directory)
    try:
        origin = f"http://127.0.0.1:{port}"
        for _ in range(100):
            if server.poll() is not None:
                raise RuntimeError(f"bootstrap exited with {server.returncode}")
            try:
                with urllib.request.urlopen(origin, timeout=2) as response:
                    html = response.read().decode()
                break
            except urllib.error.URLError:
                time.sleep(0.1)
        else:
            raise RuntimeError("Playground did not start")
        assert "Playground" in html
        script = re.search(r'<script[^>]+src="([^"]+)"', html).group(1)
        with urllib.request.urlopen(urllib.parse.urljoin(origin, script)) as response:
            assert response.status == 200 and response.read(1)
        with urllib.request.urlopen(origin + "/engine/arm.wasm") as response:
            assert response.read(4) == b"\x00asm"
    finally:
        server.terminate()
        server.wait(timeout=10)
