import hashlib
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("snapshot_bge", Path(__file__).with_name("snapshot_bge.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class SnapshotTest(unittest.TestCase):
    def fixture(self, root):
        manifest = root / "manifest.json"
        manifest.write_text(json.dumps(dict(runtime={}, model=dict(id="bge", files_sha256={"weight": "ignored"}))))
        (root / "bge").mkdir()
        (root / "bge" / "weight").write_bytes(b"fixed weight")
        return manifest

    def test_actual_file_digest_and_cli_exclusive_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = self.fixture(root)
            result = module.snapshot(manifest, root)
            self.assertEqual(result["files"]["weight"], hashlib.sha256(b"fixed weight").hexdigest())
            command = [sys.executable, str(Path(__file__).with_name("snapshot_bge.py")), str(manifest), str(root), str(root / "snapshot.json")]
            self.assertEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertEqual(json.loads((root / "snapshot.json").read_text())["files"], result["files"])

    def test_missing_and_symlinked_weights_fail_instead_of_being_attested(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = self.fixture(root)
            weight = root / "bge" / "weight"
            weight.unlink()
            with self.assertRaises(ValueError):
                module.snapshot(manifest, root)
            outside = root / "outside"
            outside.write_bytes(b"external weight")
            weight.symlink_to(outside)
            with self.assertRaises(ValueError):
                module.snapshot(manifest, root)

    def test_package_versions_come_from_actual_python_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = self.fixture(root)
            data = json.loads(manifest.read_text())
            data["runtime"] = {"torch": "expected"}
            manifest.write_text(json.dumps(data))
            with patch.object(module.importlib.metadata, "version", return_value="actual") as metadata:
                self.assertEqual(module.snapshot(manifest, root)["packages"], {"torch": "actual"})
                metadata.assert_called_once_with("torch")


if __name__ == "__main__":
    unittest.main()
