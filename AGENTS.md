# Development workflow

## Pull request previews

For every pull request that changes the site, start a preview of the PR head after pushing. Build with the repository requirements and verify the affected page responds successfully. Share the preview URL and the commit being served in the handoff. Keep the preview available for review and rebuild it after updates to the PR. Avoid changing the production Pages deployment for previews.

For development flow changes, run `uv run --no-project --with-requirements requirements.txt python scripts/preview_flow.py` from the PR checkout. The default address is http://127.0.0.1:8765/development/flow/?lang=ja. Use `--port` to select another port when needed. Stop the preview when review is complete.
