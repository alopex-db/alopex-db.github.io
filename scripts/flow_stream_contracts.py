"""Publication namespaces for independently collected dashboard streams.

Increment a stream's revision whenever its public fields or interpretation
change. Routing also binds the namespace to the reviewed routing rules.
"""
import hashlib
import json
from pathlib import Path
import sys

SCHEMA = "flow-live-v2"
REVISIONS = {
    "ci": "1", "prs": "1", "reviews": "1", "routing": "1",
    "interventions": "2", "dependencies": "1", "resources": "2",
    "local": "1", "owners": "1", "lifecycle": "1", "tokens": "1",
}


def definition(stream):
    revision = REVISIONS[stream]
    if stream == "routing":
        rules = json.loads(Path(__file__).with_name("flow-routing-contract.json").read_text(encoding="utf-8"))
        digest = hashlib.sha256(json.dumps(rules, sort_keys=True).encode()).hexdigest()
        return revision + "-" + digest
    return revision


def filename(stream):
    return stream + "-" + definition(stream) + ".json"


def compatible(document, stream):
    return (isinstance(document, dict) and document.get("schema") == SCHEMA
            and document.get("stream") == stream and document.get("definition") == definition(stream))


if __name__ == "__main__":
    print(filename(sys.argv[1]))
