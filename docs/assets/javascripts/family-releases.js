(() => {
  const root = document.getElementById("family-releases");
  if (!root) return;
  const projects = [["Alopex DB", "alopex"], ["Skulk", "alopex-skulk"], ["Chirps", "alopex-chirps"]];
  root.replaceChildren();
  for (const [name, repo] of projects) {
    const section = document.createElement("section");
    const heading = document.createElement("h3");
    heading.textContent = name;
    const status = document.createElement("p");
    status.textContent = "Loading releases…";
    const all = document.createElement("a");
    all.href = `https://github.com/alopex-db/${repo}/releases`;
    all.textContent = `All ${name} releases on GitHub`;
    section.append(heading, status, all);
    root.append(section);
    fetch(`https://api.github.com/repos/alopex-db/${repo}/releases?per_page=100`, {headers: {Accept: "application/vnd.github+json"}})
      .then(response => { if (!response.ok) throw new Error("GitHub request failed"); return response.json(); })
      .then(releases => {
        if (!Array.isArray(releases)) throw new Error("Invalid response");
        const stable = releases.filter(r => !r.draft && !r.prerelease && typeof r.tag_name === "string" && r.published_at).slice(0, 10);
        if (!stable.length) { status.textContent = "No published stable releases found."; return; }
        const list = document.createElement("ul");
        for (const release of stable) {
          const item = document.createElement("li");
          const link = document.createElement("a");
          link.href = `https://github.com/alopex-db/${repo}/releases/tag/${encodeURIComponent(release.tag_name)}`;
          link.textContent = release.name || release.tag_name;
          const date = new Date(release.published_at);
          item.append(link, document.createTextNode(Number.isNaN(date.valueOf()) ? "" : ` — ${date.toISOString().slice(0, 10)}`));
          list.append(item);
        }
        status.replaceWith(list);
      })
      .catch(() => { status.textContent = "Could not load releases. Use the GitHub link below."; });
  }
})();
