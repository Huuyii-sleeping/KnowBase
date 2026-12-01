"""Read-only BGE dependency/weight identity using the Python that will serve it."""
import argparse
import hashlib
import importlib.metadata
import json
import platform
from pathlib import Path


def snapshot(manifest_path, model_root):
    manifest = json.loads(manifest_path.read_text())
    packages = {key: importlib.metadata.version(key) for key in manifest["runtime"]}
    files = {}
    root = (model_root / manifest["model"]["id"]).resolve(strict=True)
    for name in manifest["model"]["files_sha256"]:
        target = root / name
        if target.is_symlink() or not target.is_file() or target.resolve().parent != root:
            raise ValueError("Expected a regular BGE file within model directory")
        with target.open("rb") as stream:
            files[name] = hashlib.file_digest(stream, "sha256").hexdigest()
    return dict(schema="bge-runtime-snapshot-v1", python=platform.python_version(),
                packages=packages, files=files,
                manifestSha256=hashlib.sha256(manifest_path.read_bytes()).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("model_root", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = snapshot(args.manifest, args.model_root)
    with args.output.open("x") as stream:
        json.dump(result, stream, indent=2)
        stream.write("\n")
    print(json.dumps(dict(packagesMatch=result["packages"] == json.loads(args.manifest.read_text())["runtime"],
                         weightsMatch=result["files"] == json.loads(args.manifest.read_text())["model"]["files_sha256"])))
