"""Слой хранения: SQLite, схема и запросы.

Три таблицы:
  requests     — заявки и результат классификации;
  usage        — счётчик обращений к модели по дням (лимит в день);
  classify_log — журнал попыток без ключей и без полного ответа модели.

Соединение открывается на каждый вызов: так проще и надёжнее, чем
держать одно общее соединение в многопоточном сервере.
"""
from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator

from .config import settings

# Состояния заявки. Первое — по умолчанию, как требует задание.
STATUS_PENDING = "pending"
STATUS_CLASSIFIED = "classified"
STATUS_UNAVAILABLE = "unavailable"
STATUS_LIMIT = "limit"

STATUS_LABELS = {
    STATUS_PENDING: "Ожидает классификации",
    STATUS_CLASSIFIED: "Классифицирована",
    STATUS_UNAVAILABLE: "Классификация пока недоступна",
    STATUS_LIMIT: "Лимит классификации исчерпан",
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS requests (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at     TEXT    NOT NULL,
    subject        TEXT    NOT NULL,
    body           TEXT    NOT NULL,
    name           TEXT    NOT NULL,
    contact        TEXT    NOT NULL,
    status         TEXT    NOT NULL DEFAULT 'pending',
    category       TEXT,
    summary        TEXT,
    needs_review   INTEGER NOT NULL DEFAULT 0,
    classify_error TEXT,
    classified_at  TEXT
);

CREATE TABLE IF NOT EXISTS usage (
    day      TEXT    PRIMARY KEY,
    attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS classify_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL,
    at         TEXT    NOT NULL,
    outcome    TEXT    NOT NULL,
    detail     TEXT,
    FOREIGN KEY (request_id) REFERENCES requests (id)
);

CREATE INDEX IF NOT EXISTS idx_requests_created ON requests (created_at DESC);
"""


def today() -> str:
    """Локальная дата — по ней считается суточный лимит."""
    return datetime.now().strftime("%Y-%m-%d")


def now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    path = Path(settings.db_path)
    path.parent.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA foreign_keys = ON")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """Создаёт схему при старте. Повторный запуск ничего не ломает."""
    with connect() as conn:
        conn.executescript(SCHEMA)


# ---------------------------------------------------------------------------
# Заявки
# ---------------------------------------------------------------------------

def create_request(subject: str, body: str, name: str, contact: str) -> dict[str, Any]:
    with connect() as conn:
        cur = conn.execute(
            """
            INSERT INTO requests (created_at, subject, body, name, contact, status)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (now_iso(), subject, body, name, contact, STATUS_PENDING),
        )
        request_id = cur.lastrowid

    return get_request(int(request_id))  # type: ignore[arg-type]


def get_request(request_id: int) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            "SELECT * FROM requests WHERE id = ?", (request_id,)
        ).fetchone()
    return dict(row) if row else None


def list_requests(limit: int = 200) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM requests ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
    return [dict(row) for row in rows]


def save_classification(
    request_id: int,
    *,
    status: str,
    category: str | None = None,
    summary: str | None = None,
    needs_review: bool = False,
    error: str | None = None,
) -> None:
    """Обновляет ту же заявку — новая строка не создаётся."""
    with connect() as conn:
        conn.execute(
            """
            UPDATE requests
               SET status = ?, category = ?, summary = ?,
                   needs_review = ?, classify_error = ?, classified_at = ?
             WHERE id = ?
            """,
            (
                status,
                category,
                summary,
                1 if needs_review else 0,
                error,
                now_iso() if status == STATUS_CLASSIFIED else None,
                request_id,
            ),
        )


def mark_processing(request_id: int) -> None:
    """Возвращает заявку в состояние ожидания перед повторной попыткой."""
    with connect() as conn:
        conn.execute(
            """
            UPDATE requests
               SET status = ?, category = NULL, summary = NULL,
                   needs_review = 0, classify_error = NULL
             WHERE id = ?
            """,
            (STATUS_PENDING, request_id),
        )


# ---------------------------------------------------------------------------
# Лимит обращений к модели
# ---------------------------------------------------------------------------

def attempts_today(day: str | None = None) -> int:
    with connect() as conn:
        row = conn.execute(
            "SELECT attempts FROM usage WHERE day = ?", (day or today(),)
        ).fetchone()
    return int(row["attempts"]) if row else 0


def consume_attempt(limit: int, day: str | None = None) -> int | None:
    """Списывает попытку и возвращает новое число или None, если лимит исчерпан.

    Попытка списывается до обращения к модели — неуспешные вызовы тоже
    считаются. Транзакция немедленная, чтобы два одновременных запроса
    не получили одну и ту же последнюю попытку.
    """
    day = day or today()
    path = Path(settings.db_path)
    path.parent.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(path, timeout=15, isolation_level=None)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("BEGIN IMMEDIATE")

        row = conn.execute(
            "SELECT attempts FROM usage WHERE day = ?", (day,)
        ).fetchone()
        used = int(row["attempts"]) if row else 0

        if used >= limit:
            conn.execute("ROLLBACK")
            return None

        used += 1
        conn.execute(
            """
            INSERT INTO usage (day, attempts) VALUES (?, ?)
            ON CONFLICT (day) DO UPDATE SET attempts = excluded.attempts
            """,
            (day, used),
        )
        conn.execute("COMMIT")
        return used
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    finally:
        conn.close()


def log_classify(request_id: int, outcome: str, detail: str | None = None) -> None:
    """Короткая запись о попытке. Без ключа и без тела ответа модели."""
    with connect() as conn:
        conn.execute(
            "INSERT INTO classify_log (request_id, at, outcome, detail) VALUES (?, ?, ?, ?)",
            (request_id, now_iso(), outcome, detail),
        )


def recent_log(limit: int = 50) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM classify_log ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
    return [dict(row) for row in rows]
