"""Build and serve an isolated development flow preview from this checkout."""
import argparse
import json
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
    parser.add_argument("--local-snapshot", type=Path, help="Use a reviewed public local envelope for a work-evidence preview")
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
        if args.local_snapshot:
            payload = json.loads(args.local_snapshot.read_text(encoding="utf-8"))
            if payload.get("schema") != "flow-live-v2" or payload.get("stream") != "local":
                raise ValueError("Expected a public local stream envelope")
            (site / "preview-local.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            asset = site / "assets/javascripts/flow-live.js"
            script = asset.read_text(encoding="utf-8")
            original = "source + core.filename(name) + query"
            if original not in script:
                raise ValueError("Preview fetch hook not found")
            asset.write_text(script.replace(original, '(name === "local" ? "/preview-local.json" : ' + original + ')'), encoding="utf-8")
            page = site / "development/flow/index.html"
            page.write_text(page.read_text(encoding="utf-8").replace("</head>", '<meta name="flow-preview" content="true"></head>'), encoding="utf-8")
        else:
            from preview_issue_data import build_issue_preview
            build_issue_preview(root, site)
        with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
            print(f"Preview: http://127.0.0.1:{args.port}/development/flow/?lang=ja", flush=True)
            server.serve_forever()


if __name__ == "__main__":
    main()

