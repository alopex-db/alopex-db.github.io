"""Render published GitHub release notes into the Pages build."""
import html
import json
import os
from pathlib import Path
from urllib.request import Request, urlopen

PROJECTS = (("Alopex DB", "alopex"), ("Skulk", "alopex-skulk"), ("Chirps", "alopex-chirps"))


def releases(repo):
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "alopex-release-history"}
    if os.getenv("GITHUB_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["GITHUB_TOKEN"]
    result = []
    for page in range(1, 101):
        url = f"https://api.github.com/repos/alopex-db/{repo}/releases?per_page=100&page={page}"
        with urlopen(Request(url, headers=headers), timeout=30) as response:
            batch = json.load(response)
        if not isinstance(batch, list):
            raise ValueError("Invalid GitHub release response")
        result.extend(r for r in batch if not r["draft"] and not r["prerelease"])
        if len(batch) < 100:
            return sorted(result, key=lambda r: r["published_at"], reverse=True)
    raise ValueError("Release pagination limit exceeded")


def render(projects):
    parts = ["## Published release notes\n", "Release notes are retrieved from GitHub when this site is built.\n"]
    for name, repo, entries in projects:
        parts.append(f"### {name}\n")
        if not entries:
            parts.append("No published stable releases.\n")
        for r in entries:
            tag = html.escape(r["tag_name"])
            title = html.escape(r.get("name") or r["tag_name"])
            date = html.escape(r["published_at"][:10])
            from urllib.parse import quote
            url = f"https://github.com/alopex-db/{repo}/releases/tag/{quote(r['tag_name'], safe='')}"
            body = html.escape(r.get("body") or "No release notes provided.")
            parts.append(f'<details><summary><a href="{url}">{title}</a> — {date}</summary><pre><code>{body}</code></pre></details>\n')
    return "\n".join(parts)


def main():
    page = Path("docs/releases.md")
    source = page.read_text(encoding="utf-8")
    start = source.index("<!-- RELEASES:START -->")
    end = source.index("<!-- RELEASES:END -->", start)
    generated = render((name, repo, releases(repo)) for name, repo in PROJECTS)
    page.write_text(source[:start] + "<!-- RELEASES:START -->\n\n" + generated + "\n" + source[end:], encoding="utf-8")


if __name__ == "__main__":
    main()
