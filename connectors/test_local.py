from pathlib import Path
import json
import sqlite3
import tempfile
import unittest
from local import describe


class LocalDiscovery(unittest.TestCase):
    def test_metadata_only(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root/"in.csv").write_text("nom;ville\nPRIVE;PRIVE\n", encoding="utf-8")
            (root/"in.json").write_text('[{"a":"PRIVE"},{"b":123}]', encoding="utf-8")
            db = sqlite3.connect(root/"in.db")
            db.executescript("CREATE TABLE a(id INTEGER PRIMARY KEY); CREATE TABLE b(id INTEGER REFERENCES a(id), val TEXT); INSERT INTO b VALUES(1,'PRIVE');")
            db.close()
            rows = [r for f in ("in.csv","in.json","in.db") for r in describe(root/f)]
            self.assertNotIn("PRIVE", json.dumps(rows))
            self.assertEqual(rows[0]["fields"], ["nom","ville"])
            self.assertEqual(rows[1]["fields"], ["a","b"])
            self.assertEqual(rows[3]["related"], ["in.db/a"])


if __name__ == "__main__":
    unittest.main()
