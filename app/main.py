"""Сервис заявок веломастерской «Велобайк».

Порядок обработки заявки:
  1. проверка полей на сервере;
  2. сохранение в SQLite — заявка существует, что бы ни случилось дальше;
  3. попытка классификации (если не исчерпан суточный лимит);
  4. запись результата в ту же строку.

Статика отдаётся из корня проекта, поэтому GitHub Pages продолжает
работать как витрина без серверной части.
"""
from __future__ import annotations

import re
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import db
from .config import BASE_DIR, settings
from .llm import ClassifyResult, classify
from .security import COOKIE_NAME, check_password, is_valid_token, make_token

SUBJECT_LIMIT = 80
BODY_LIMIT = 2000
NAME_LIMIT = 80

MESSAGE_UNAVAILABLE = "Заявка сохранена, классификация пока недоступна"
MESSAGE_LIMIT = "Заявка сохранена, лимит обращений к модели на сегодня исчерпан"

app = FastAPI(title="Велобайк — заявки", docs_url="/api/docs", openapi_url="/api/openapi.json")


@app.on_event("startup")
def on_startup() -> None:
    db.init_db()


# ---------------------------------------------------------------------------
# Проверка полей — та же логика, что в браузере, но её нельзя обойти
# ---------------------------------------------------------------------------

def _clean(data: dict, key: str) -> str:
    value = data.get(key, "")
    return value.strip() if isinstance(value, str) else ""


def validate(data: dict) -> tuple[dict[str, str], dict[str, str]]:
    """Возвращает (очищенные значения, ошибки по полям)."""
    subject = _clean(data, "subject")
    body = _clean(data, "body")
    name = _clean(data, "name")
    contact = _clean(data, "contact")
    consent = data.get("consent") is True

    errors: dict[str, str] = {}

    if not subject:
        errors["subject"] = "Укажите тему заявки — одну короткую фразу."
    elif len(subject) > SUBJECT_LIMIT:
        errors["subject"] = f"Тема не должна быть длиннее {SUBJECT_LIMIT} символов."

    if not body:
        errors["body"] = "Опишите, что нужно сделать."
    elif len(body) > BODY_LIMIT:
        errors["body"] = f"Текст не должен быть длиннее {BODY_LIMIT} символов."

    if not name:
        errors["name"] = "Укажите имя — как к вам обращаться."
    elif len(name) < 2 or not re.search(r"[A-Za-zА-Яа-яЁё]", name):
        errors["name"] = "Имя слишком короткое: нужно хотя бы две буквы."
    elif len(name) > NAME_LIMIT:
        errors["name"] = f"Имя не должно быть длиннее {NAME_LIMIT} символов."

    if not contact:
        errors["contact"] = "Укажите телефон или почту — один способ связи."
    elif "@" in contact:
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]{2,}", contact):
            errors["contact"] = "Проверьте адрес почты — например, name@mail.ru."
    else:
        if not re.fullmatch(r"[+\d\s()\-]+", contact):
            errors["contact"] = "Похоже на опечатку: нужен телефон или адрес почты."
        else:
            digits = re.sub(r"\D", "", contact)
            if len(digits) < 10:
                errors["contact"] = "Проверьте номер телефона: нужно не меньше 10 цифр."
            elif len(digits) > 15:
                errors["contact"] = "В номере телефона слишком много цифр."

    if not consent:
        errors["consent"] = "Отметьте согласие на обработку данных — без него заявку отправить нельзя."

    return (
        {"subject": subject, "body": body, "name": name, "contact": contact},
        errors,
    )


# ---------------------------------------------------------------------------
# Классификация — один путь для новой заявки и для повтора
# ---------------------------------------------------------------------------

def run_classification(request_id: int, subject: str, body: str) -> dict:
    """Списывает попытку, спрашивает модель, пишет результат в ту же заявку."""
    used = db.consume_attempt(settings.daily_limit)

    if used is None:
        db.save_classification(
            request_id,
            status=db.STATUS_LIMIT,
            error=f"лимит {settings.daily_limit} попыток в сутки исчерпан",
        )
        db.log_classify(request_id, "limit", "попытка не списана")
        return {
            "status": db.STATUS_LIMIT,
            "message": MESSAGE_LIMIT,
            "attempts_left": 0,
            "limit": settings.daily_limit,
        }

    result: ClassifyResult = classify(subject, body, settings)

    if result.ok:
        db.save_classification(
            request_id,
            status=db.STATUS_CLASSIFIED,
            category=result.category,
            summary=result.summary,
            needs_review=result.needs_review,
        )
        db.log_classify(request_id, "ok", result.category)
    else:
        db.save_classification(
            request_id,
            status=db.STATUS_UNAVAILABLE,
            error=result.error_text,
        )
        db.log_classify(request_id, "error", result.error_text)

    return {
        "status": db.STATUS_CLASSIFIED if result.ok else db.STATUS_UNAVAILABLE,
        "category": result.category,
        "summary": result.summary,
        "needs_review": result.needs_review,
        "message": None if result.ok else MESSAGE_UNAVAILABLE,
        "attempts_left": max(settings.daily_limit - used, 0),
        "limit": settings.daily_limit,
    }


def public_request(row: dict) -> dict:
    """Заявка в том виде, в каком её можно показывать в браузере."""
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "subject": row["subject"],
        "body": row["body"],
        "name": row["name"],
        "contact": row["contact"],
        "status": row["status"],
        "status_label": db.STATUS_LABELS.get(row["status"], row["status"]),
        "category": row["category"],
        "summary": row["summary"],
        "needs_review": bool(row["needs_review"]),
    }


# ---------------------------------------------------------------------------
# Доступ в раздел заявок
# ---------------------------------------------------------------------------

def require_admin(request: Request) -> None:
    if not settings.admin_ready:
        raise HTTPException(
            status_code=503,
            detail="Раздел заявок не настроен: задайте ADMIN_PASSWORD и SESSION_SECRET в .env",
        )
    if not is_valid_token(request.cookies.get(COOKIE_NAME), settings):
        raise HTTPException(status_code=401, detail="Нужен вход в раздел заявок")


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------

@app.post("/api/requests", status_code=201)
async def create_request(request: Request) -> JSONResponse:
    try:
        data = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Ожидался JSON")

    if not isinstance(data, dict):
        raise HTTPException(status_code=400, detail="Ожидался объект JSON")

    clean, errors = validate(data)
    if errors:
        return JSONResponse(
            status_code=422,
            content={"message": "Проверьте поля формы", "errors": errors},
        )

    row = db.create_request(
        subject=clean["subject"],
        body=clean["body"],
        name=clean["name"],
        contact=clean["contact"],
    )

    # Заявка уже сохранена. Дальше — только классификация.
    classification = run_classification(row["id"], clean["subject"], clean["body"])

    fresh = db.get_request(row["id"]) or row
    return JSONResponse(
        status_code=201,
        content={
            "request": public_request(fresh),
            "classification": classification,
        },
    )


@app.get("/api/requests", dependencies=[Depends(require_admin)])
def get_requests() -> dict:
    return {
        "items": [public_request(row) for row in db.list_requests()],
        "limit": settings.daily_limit,
        "attempts_today": db.attempts_today(),
        "mode": settings.llm_mode,
    }


@app.post("/api/requests/{request_id}/classify", dependencies=[Depends(require_admin)])
def retry_classification(request_id: int) -> dict:
    row = db.get_request(request_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Заявка не найдена")

    db.mark_processing(request_id)
    classification = run_classification(request_id, row["subject"], row["body"])

    fresh = db.get_request(request_id) or row
    return {"request": public_request(fresh), "classification": classification}


@app.get("/api/status")
def status() -> dict:
    used = db.attempts_today()
    return {
        "mode": settings.llm_mode,
        "provider": settings.llm_base_url,
        "model": settings.llm_model,
        "limit": settings.daily_limit,
        "attempts_today": used,
        "attempts_left": max(settings.daily_limit - used, 0),
        "admin_ready": settings.admin_ready,
    }


@app.post("/api/login")
async def login(request: Request) -> Response:
    if not settings.admin_ready:
        raise HTTPException(
            status_code=503,
            detail="Раздел заявок не настроен: задайте ADMIN_PASSWORD и SESSION_SECRET в .env",
        )

    try:
        data = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Ожидался JSON")

    password = data.get("password") if isinstance(data, dict) else None
    if not isinstance(password, str) or not check_password(password, settings):
        return JSONResponse(status_code=401, content={"message": "Неверный пароль"})

    response = JSONResponse(content={"ok": True})
    response.set_cookie(
        COOKIE_NAME,
        make_token(settings),
        max_age=settings.session_hours * 3600,
        httponly=True,
        samesite="lax",
    )
    return response


@app.post("/api/logout")
def logout() -> Response:
    response = JSONResponse(content={"ok": True})
    response.delete_cookie(COOKIE_NAME)
    return response


@app.get("/api/session")
def session(request: Request) -> dict:
    return {
        "authorized": is_valid_token(request.cookies.get(COOKIE_NAME), settings),
        "admin_ready": settings.admin_ready,
    }


# ---------------------------------------------------------------------------
# Страницы и статика
# ---------------------------------------------------------------------------

@app.get("/")
def index_page() -> FileResponse:
    return FileResponse(BASE_DIR / "index.html", media_type="text/html; charset=utf-8")


@app.get("/admin")
def admin_page() -> FileResponse:
    return FileResponse(BASE_DIR / "admin.html", media_type="text/html; charset=utf-8")


@app.get("/styles.css")
def styles() -> FileResponse:
    return FileResponse(BASE_DIR / "styles.css", media_type="text/css; charset=utf-8")


@app.get("/admin.css")
def admin_styles() -> FileResponse:
    return FileResponse(BASE_DIR / "admin.css", media_type="text/css; charset=utf-8")


@app.get("/script.js")
def script() -> FileResponse:
    return FileResponse(BASE_DIR / "script.js", media_type="application/javascript; charset=utf-8")


@app.get("/admin.js")
def admin_script() -> FileResponse:
    return FileResponse(BASE_DIR / "admin.js", media_type="application/javascript; charset=utf-8")


@app.get("/favicon.ico")
def favicon() -> Response:
    return Response(status_code=204)


app.mount("/photos", StaticFiles(directory=BASE_DIR / "photos"), name="photos")
