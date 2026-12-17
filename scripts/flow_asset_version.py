"""Version dashboard assets by content so Pages caches follow site builds."""
from hashlib import sha256
from pathlib import Path
import re


def asset_version(root):
    root = Path(root)
    template = (root / "docs/overrides/flow-dashboard.html").read_text(encoding="utf-8")
    assets = sorted(set(re.findall(r"""['"](assets/(?:javascripts|stylesheets)/[^'"]+)['"]\s*\|\s*url""", template)))
    if not assets:
        raise ValueError("No dashboard assets found")
    digest = sha256()
    for asset in assets:
        digest.update(asset.encode("utf-8") + b"\0")
        digest.update((root / "docs" / asset).read_bytes() + b"\0")
    return digest.hexdigest()[:16]


def on_config(config):
    config.extra["flow_asset_version"] = asset_version(Path(config.config_file_path).resolve().parent)
    return config
