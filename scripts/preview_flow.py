"""Build and serve an isolated development flow preview from this checkout."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="alopex-flow-preview-") as temporary:
        scratch = Path(temporary)
        source = scratch / "source"
        shutil.copytree(root, source, ignore=shutil.ignore_patterns(
            ".git", ".venv", "site", "work", "__pycache__", "node_modules"))
        sys.path.insert(0, str(source / "scripts"))
        from development_flow import render
        page = source / "docs" / "development" / "flow.md"
        page.parent.mkdir(parents=True, exist_ok=True)
        page.write_text(render(), encoding="utf-8")
        site = scratch / "site"
        subprocess.run([sys.executable, "-m", "mkdocs", "build", "--site-dir", str(site)],
                       cwd=source, check=True)
        handler = partial(SimpleHTTPRequestHandler, directory=str(site))
        from preview_issue_data import build_issue_preview
        build_issue_preview(root, site)
        with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
            print(f"Preview: http://127.0.0.1:{args.port}/development/flow/?lang=ja", flush=True)
            server.serve_forever()


if __name__ == "__main__":
    main()
