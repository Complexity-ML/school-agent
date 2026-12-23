"""Export de métadonnées sur une liste explicite de fichiers, sans dépendance."""
import argparse
import csv
import json
import os
from pathlib import Path
import sqlite3
import time
import urllib.parse
import urllib.request


def describe(path):
    name = path.name
    ext = path.suffix.lower()
    if ext in {".sqlite", ".sqlite3", ".db"}:
        db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
        try:
            db.execute("PRAGMA trusted_schema = OFF")
            for table, in db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
                fields = [r[0] for r in db.execute("SELECT name FROM pragma_table_info(?)", (table,))]
                related = [name + "/" + r[2] for r in db.execute("SELECT * FROM pragma_foreign_key_list(?)", (table,))]
                yield {"id":name+"/"+table, "kind":"resource", "name":table, "fields":fields, "related":related}
        finally:
            db.close()
        return
    with path.open(encoding="utf-8-sig", newline="") as stream:
        if ext == ".csv":
            header = stream.readline()
            if not header:
                raise ValueError("CSV vide")
            delimiter = max([",", ";", "\t"], key=header.count)
            fields = next(csv.reader([header], delimiter=delimiter))
        elif ext == ".json":
            data = json.load(stream)
            records = data if isinstance(data, list) else [data]
            if not records or not all(isinstance(row, dict) for row in records):
                raise ValueError("Objet JSON ou liste d’objets attendue")
            fields = sorted({key for row in records for key in row})
        else:
            raise ValueError("Type de fichier inconnu")
    yield {"id":name, "name":path.stem, "kind":"resource", "fields":fields}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("--push", help="URL complète du point de réception School Agent")
    parser.add_argument("--interval", type=int, default=0, help="Secondes entre deux exports (minimum 30)")
    args = parser.parse_args()
    if args.interval and (not args.push or args.interval < 30):
        parser.error("--interval exige --push et un délai d’au moins 30 secondes")
    if args.push:
        url = urllib.parse.urlsplit(args.push)
        if url.scheme != "https" and not (url.scheme=="http" and url.hostname in ("localhost","127.0.0.1","::1")):
            parser.error("HTTPS requis hors boucle locale")
        token = os.environ.get("SCHOOL_AGENT_SOURCE_TOKEN")
        if not token:
            parser.error("SCHOOL_AGENT_SOURCE_TOKEN absent")
    while True:
        items = [item for path in args.files for item in describe(path)]
        if len({item["id"] for item in items}) != len(items):
            parser.error("Noms de fichiers ou de ressources en double")
        payload = json.dumps({"capabilities":items}, ensure_ascii=False)
        if not args.push:
            print(payload)
            return
        request = urllib.request.Request(args.push, data=payload.encode(), method="PUT",
            headers={"Authorization":"Bearer "+token, "Content-Type":"application/json"})
        with urllib.request.build_opener(NoRedirect).open(request, timeout=20) as result:
            print(result.status, len(items), "ressources", flush=True)
        if not args.interval:
            return
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
