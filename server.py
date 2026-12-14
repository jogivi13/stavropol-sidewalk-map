"""Сайт и очередь сообщений жителей (Python 3.10+)."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
KINDS = ("Ямы и провалы", "Разбитая плитка", "Разрушенный асфальт", "Другое")


def validate(value):
    if not isinstance(value, dict):
        raise ValueError("Некорректное сообщение.")
    lat, lon = value.get("lat"), value.get("lon")
    if (type(lat) not in (int, float) or type(lon) not in (int, float)
            or not 44.9488 <= lat <= 45.1201 or not 41.6957 <= lon <= 42.1467):
        raise ValueError("Укажите место в районе Ставрополя.")
    kind, text = value.get("kind"), value.get("description")
    if kind not in KINDS or not isinstance(text, str) or not 10 <= len(text.strip()) <= 500:
        raise ValueError("Выберите тип дефекта и добавьте описание от 10 до 500 символов.")
    return round(lat, 6), round(lon, 6), kind, text.strip()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def list_directory(self, path):
        self.send_error(404)
        return None

    def respond(self, status, value):
        body = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?", 1)[0] != "/api/reports":
            super().do_GET()
            return
        with closing(sqlite3.connect(self.server.database)) as db:
            db.row_factory = sqlite3.Row
            reports = db.execute(
                "SELECT id, lat, lon, kind, description, created FROM reports "
                "WHERE status = 'approved' ORDER BY created DESC"
            ).fetchall()
        self.respond(200, [dict(report) for report in reports])

    def do_POST(self):
        if self.path != "/api/reports":
            self.respond(404, {"error": "Страница не найдена."})
            return
        origin = self.headers.get("Origin")
        try:
            if origin and urlsplit(origin).netloc != self.headers.get("Host"):
                self.respond(403, {"error": "Откройте форму на сайте карты."})
                return
            if self.headers.get_content_type() != "application/json":
                raise ValueError("Ожидается сообщение в формате JSON.")
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 8192:
                raise ValueError("Недопустимый размер сообщения.")
            report = validate(json.loads(self.rfile.read(size)))
        except (json.JSONDecodeError, UnicodeError):
            self.respond(400, {"error": "Некорректный формат сообщения."})
            return
        except ValueError as error:
            self.respond(400, {"error": str(error)})
            return

        report_id = uuid4().hex[:12]
        created = datetime.now(timezone.utc).isoformat(timespec="seconds")
        with closing(sqlite3.connect(self.server.database)) as db, db:
            db.execute(
                "INSERT INTO reports (id, lat, lon, kind, description, created) "
                "VALUES (?, ?, ?, ?, ?, ?)", (report_id, *report, created)
            )
        self.respond(201, {"id": report_id})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=ROOT / "reports.sqlite3")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000)
    commands.add_parser("pending")
    for action in ("approve", "reject"):
        commands.add_parser(action).add_argument("id")
    args = parser.parse_args()

    with closing(sqlite3.connect(args.db)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS reports (
            id TEXT PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL,
            kind TEXT NOT NULL, description TEXT NOT NULL, created TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending'
        )""")
        if args.command == "pending":
            rows = db.execute(
                "SELECT id, lat, lon, kind, description FROM reports "
                "WHERE status = 'pending' ORDER BY created"
            ).fetchall()
            for report_id, lat, lon, kind, description in rows:
                print(f"{report_id} | {lat:.6f}, {lon:.6f} | {kind} | "
                      + " ".join(description.splitlines()))
            if not rows:
                print("Сообщений на проверке нет.")
        if args.command in {"approve", "reject"}:
            status = "approved" if args.command == "approve" else "rejected"
            result = db.execute("UPDATE reports SET status = ? WHERE id = ?", (status, args.id))
            if not result.rowcount:
                parser.error("Сообщение с таким ID не найдено.")
            print(f"{args.id}: {status}")
    if args.command == "serve":
        with ThreadingHTTPServer((args.host, args.port), Handler) as server:
            server.database = args.db
            print(f"Карта: http://{args.host}:{server.server_port}", flush=True)
            server.serve_forever()


if __name__ == "__main__":
    main()
