import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
REQUIRED = (
    "main.py",
    "plugin.json",
    "LICENSE.md",
    "THIRD_PARTY_NOTICES.md",
    "dist/index.js",
    "py_modules/deckyhub/registry.py",
)


class ReleasePackageTests(unittest.TestCase):
    def verify(self, extra):
        with tempfile.TemporaryDirectory() as home:
            path = Path(home) / "release.zip"
            with ZipFile(path, "w") as archive:
                for name in (*REQUIRED, extra):
                    archive.writestr(f"DeckyHub/{name}", "x")
                archive.writestr("DeckyHub/package.json", (ROOT / "package.json").read_text(encoding="utf-8"))
            command = [sys.executable, str(ROOT / "devtools" / "verify-release.py"), str(path)]
            return subprocess.run(command, cwd=ROOT, capture_output=True).returncode

    def test_only_the_vendored_certificate_bundle_may_be_a_pem(self):
        self.assertEqual(self.verify("py_modules/deckyhub_vendor/cp311/certifi/cacert.pem"), 0)
        for name in ("cacert.pem", "py_modules/deckyhub_vendor/cp311/certifi/key.pem", "certifi/cacert.pem"):
            with self.subTest(name=name):
                self.assertNotEqual(self.verify(name), 0)

    def test_third_party_notices_list_the_shipped_python_versions(self):
        notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
        requirements = (ROOT / "requirements-remote.txt").read_text(encoding="utf-8")
        pins = re.findall(r"^([A-Za-z][\w-]*)==([\w.]+)", requirements, re.MULTILINE)
        self.assertTrue(pins)
        for name, version in pins:
            row = re.escape(f"[{name}]") + r"\([^)]*\) " + re.escape(version) + r"\b"
            self.assertRegex(
                notices, re.compile(row, re.IGNORECASE), f"update {name} to {version} in THIRD_PARTY_NOTICES.md"
            )


if __name__ == "__main__":
    unittest.main()
