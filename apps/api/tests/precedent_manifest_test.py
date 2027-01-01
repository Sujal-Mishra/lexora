"""Pure reviewed-manifest gate tests. No network, database or public source content."""
import importlib.util
import pathlib
import json
import subprocess
import sys
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    "precedent_manifest", pathlib.Path(__file__).resolve().parents[1] / "scripts" / "precedent-manifest.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ReviewedManifestTest(unittest.TestCase):
    row = dict(path="2024_1_100_110", year=2024, title="Synthetic", bench="Panel",
               neutralCitation="2024 INSC 1", reporterCitation=None, decisionDate="2024-02-01")

    def test_only_prior_reviewed_subset(self):
        second = {**self.row, "path": "2024_1_120_130", "neutralCitation": "2024 INSC 2"}
        approved = {**second, "expectedSha256": "a" * 64}
        self.assertEqual(module.reviewed_manifest([self.row, second], [approved]), [approved])

    def test_reject_missing_hash_and_metadata_drift(self):
        for change in ({}, {"expectedSha256": "A" * 64}, {"expectedSha256": "bad"},
                       {"expectedSha256": "a" * 64, "title": "Substituted"},
                       {"expectedSha256": "a" * 64, "path": "2024_1_120_130"},
                       {"expectedSha256": "a" * 64, "neutralCitation": "2024 INSC 2"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                module.reviewed_manifest([self.row], [{**self.row, **change}])

    def test_reject_duplicate_reviewed_identity(self):
        approved = {**self.row, "expectedSha256": "a" * 64}
        for other in (approved, {**approved, "expectedSha256": "b" * 64}):
            with self.assertRaises(ValueError):
                module.reviewed_manifest([self.row], [approved, other])


    @unittest.skipUnless(importlib.util.find_spec("duckdb"), "Optional DuckDB CLI fixture")
    def test_real_metadata_cli_requires_review(self):
        import duckdb
        with tempfile.TemporaryDirectory(prefix="lexora-manifest-test-") as folder:
            root = pathlib.Path(folder)
            con = duckdb.connect(":memory:")
            try:
                con.execute("""CREATE TABLE metadata(path VARCHAR,title VARCHAR,judge VARCHAR,case_id VARCHAR,citation VARCHAR,decision_date VARCHAR,court VARCHAR)""")
                con.executemany("INSERT INTO metadata VALUES (?,?,?,?,?,?,?)", [
                    ("2024_1_100_110", "Synthetic A", "Panel", "2024 INSC 1", None, "01-02-2024", "Supreme Court of India"),
                    ("2024_1_120_130", "Synthetic B", "Panel", "2024 INSC 2", None, "01-03-2024", "Supreme Court of India"),
                    ("2024_1_140_150", "Wrong year", "Panel", "2023 INSC 3", None, "01-02-2024", "Supreme Court of India"),
                ])
                out = str(root / "2024.parquet").replace("'", "''")
                con.execute(f"COPY metadata TO '{out}' (FORMAT PARQUET)")
            finally:
                con.close()
            candidates, reviewed, ingest = root / "candidates.json", root / "reviewed.json", root / "manifest.json"
            base = [sys.executable, spec.origin, "--metadata-dir", folder, "--years", "2024", "--per-year", "10"]
            result = subprocess.run(base+["--output", str(candidates)], capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            subprocess.run(base+["--candidates-only", "--output", str(candidates)], check=True, capture_output=True)
            rows = json.loads(candidates.read_text("utf-8"))
            self.assertEqual(len(rows), 2)
            self.assertTrue(all("expectedSha256" not in row for row in rows))
            approved = {**rows[0], "expectedSha256": "a"*64}
            reviewed.write_text(json.dumps([approved]), "utf-8")
            subprocess.run(base+["--reviewed", str(reviewed), "--output", str(ingest)], check=True, capture_output=True)
            self.assertEqual(json.loads(ingest.read_text("utf-8")), [approved])
            previous = ingest.read_bytes()
            approved["title"] = "Substituted"
            reviewed.write_text(json.dumps([approved]), "utf-8")
            result = subprocess.run(base+["--reviewed", str(reviewed), "--output", str(ingest)], capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(ingest.read_bytes(), previous)


if __name__ == "__main__":
    unittest.main()
