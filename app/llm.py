"""Классификация заявок через OpenAI-совместимый API.

Один клиент закрывает DeepSeek, OpenAI, OpenRouter, Groq, Ollama
и LM Studio — меняются только три строки в .env. Привязки к
конкретному провайдеру в коде нет.

Ответ модели всегда проверяется здесь: категория строго из списка,
описание непустое, признак ручной проверки — булево. Для категории
«Другое» ручная проверка включается принудительно, даже если модель
сказала «нет».

Ключ читается из настроек и уходит только в заголовок запроса.
В логи и в ответы API он не попадает.
"""
from __future__ import annotations

import json
import socket
import urllib.error
import urllib.request
from dataclasses import dataclass, field

from .config import Settings

CATEGORY_NEW = "Новый заказ"
CATEGORY_CURRENT = "Текущий заказ"
CATEGORY_OTHER = "Другое"
CATEGORIES = (CATEGORY_NEW, CATEGORY_CURRENT, CATEGORY_OTHER)

SUMMARY_LIMIT = 200

# Коды ошибок, которые видит сервер. Человеку показывается одна фраза.
ERR_NO_KEY = "no_key"
ERR_TIMEOUT = "timeout"
ERR_RATE_LIMIT = "rate_limit"
ERR_NETWORK = "network"
ERR_PROVIDER = "provider_error"
ERR_BAD_RESPONSE = "bad_response"
ERR_UNKNOWN_CATEGORY = "unknown_category"
ERR_EMPTY = "empty_response"

SYSTEM_PROMPT = (
    "Ты классифицируешь заявки веломастерской «Велобайк». "
    "Мастерская делает настройку велосипедов, мойку и доставку.\n\n"
    "Выбери ровно одну категорию:\n"
    f"— «{CATEGORY_NEW}»: человек хочет заказать обслуживание или новую работу;\n"
    f"— «{CATEGORY_CURRENT}»: вопрос или изменение по уже начатому заказу;\n"
    f"— «{CATEGORY_OTHER}»: информации мало, тема посторонняя "
    "или в обращении смешаны две категории.\n\n"
    "Не задавай вопросов и не пересказывай заявку. Ответь только JSON-объектом.\n"
    'Формат: {"category": "<одна из категорий>", "summary": "<кратко, до 20 слов>", '
    '"needs_review": <true или false>}\n'
    f"Для категории «{CATEGORY_OTHER}» поле needs_review всегда true."
)

# Часть моделей (особенно небольшие локальные) не слушают system-роль,
# поэтому инструкция коротко повторяется в сообщении пользователя.
# Облачным моделям это не мешает.
USER_TEMPLATE = (
    "Заявка веломастерской.\n"
    "Тема: {subject}\n"
    "Текст: {body}\n\n"
    "Ответь одним JSON-объектом без markdown и без пояснений:\n"
    '{{"category": "Новый заказ" | "Текущий заказ" | "Другое", '
    '"summary": "кратко, до 20 слов", "needs_review": true | false}}'
)


@dataclass
class ClassifyResult:
    """Результат одной попытки классификации."""

    ok: bool
    category: str | None = None
    summary: str | None = None
    needs_review: bool = False
    error: str | None = None
    detail: str = ""

    @property
    def error_text(self) -> str:
        """Короткое пояснение для журнала — без ключа и без тела ответа."""
        return f"{self.error}: {self.detail}"[:300] if self.detail else (self.error or "")


# ---------------------------------------------------------------------------
# Разбор ответа модели
# ---------------------------------------------------------------------------

def extract_json(text: str) -> str | None:
    """Вытаскивает первый цельный JSON-объект из ответа.

    Модели любят добавлять ```json и пояснения вокруг — это нормально,
    нам нужен только объект.
    """
    start = text.find("{")
    if start == -1:
        return None

    depth = 0
    in_string = False
    escaped = False

    for index in range(start, len(text)):
        char = text[index]

        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue

        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return text[start:index + 1]

    return None


def parse_response(content: str) -> ClassifyResult:
    """Строгая проверка ответа модели. Ничего не доверяем на слово."""
    if not content or not content.strip():
        return ClassifyResult(ok=False, error=ERR_EMPTY, detail="пустой ответ")

    raw = extract_json(content)
    if raw is None:
        return ClassifyResult(ok=False, error=ERR_BAD_RESPONSE, detail="в ответе нет JSON")

    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return ClassifyResult(ok=False, error=ERR_BAD_RESPONSE, detail="JSON не разбирается")

    if not isinstance(data, dict):
        return ClassifyResult(ok=False, error=ERR_BAD_RESPONSE, detail="JSON не объект")

    category = str(data.get("category", "")).strip()
    summary = str(data.get("summary", "")).strip()
    needs_review = data.get("needs_review")

    if category not in CATEGORIES:
        return ClassifyResult(
            ok=False,
            error=ERR_UNKNOWN_CATEGORY,
            detail=f"категория «{category[:40]}» не из списка",
        )

    if not summary:
        return ClassifyResult(ok=False, error=ERR_BAD_RESPONSE, detail="пустое описание")

    if not isinstance(needs_review, bool):
        return ClassifyResult(
            ok=False,
            error=ERR_BAD_RESPONSE,
            detail="needs_review не булево",
        )

    # Требование задания: для «Другое» ручная проверка обязательна
    if category == CATEGORY_OTHER:
        needs_review = True

    return ClassifyResult(
        ok=True,
        category=category,
        summary=summary[:SUMMARY_LIMIT],
        needs_review=needs_review,
    )


# ---------------------------------------------------------------------------
# Демонстрационный режим: те же ветки, но без сети и без денег
# ---------------------------------------------------------------------------

DEMO_SCENARIOS = {
    "ok": "обычная заявка: категория определена",
    "other": "категория «Другое», ручная проверка включается принудительно",
    "invalid_json": "модель вернула текст без JSON",
    "unknown_category": "модель вернула категорию не из списка",
    "empty": "модель вернула пустой ответ",
    "timeout": "модель не ответила вовремя",
    "rate_limit": "провайдер ограничил частоту запросов",
}


def _demo_result(scenario: str, subject: str, body: str) -> ClassifyResult:
    """Ответ по сценарию. Разбор идёт через тот же parse_response."""
    if scenario == "timeout":
        return ClassifyResult(ok=False, error=ERR_TIMEOUT, detail="демо: таймаут")
    if scenario == "rate_limit":
        return ClassifyResult(ok=False, error=ERR_RATE_LIMIT, detail="демо: лимит провайдера")
    if scenario == "invalid_json":
        return parse_response("Извините, не могу классифицировать эту заявку.")
    if scenario == "unknown_category":
        return parse_response('{"category": "Ремонт", "summary": "тест", "needs_review": false}')
    if scenario == "empty":
        return parse_response("")

    if scenario == "other":
        return parse_response(
            '{"category": "Другое", "summary": "Тема смешанная, нужен человек", '
            '"needs_review": false}'
        )

    # Сценарий по умолчанию: простая эвристика, чтобы демо было живым
    text = f"{subject} {body}".lower()
    if any(word in text for word in ("заказ", "срок", "готов", "когда", "измен")):
        category = CATEGORY_CURRENT
        summary = "Вопрос по текущему заказу"
    elif any(word in text for word in ("настро", "мойк", "достав", "велосипед", "цен")):
        category = CATEGORY_NEW
        summary = "Запрос на обслуживание велосипеда"
    else:
        category = CATEGORY_OTHER
        summary = "Недостаточно информации для категории"

    return parse_response(
        json.dumps(
            {"category": category, "summary": summary, "needs_review": category == CATEGORY_OTHER},
            ensure_ascii=False,
        )
    )


# ---------------------------------------------------------------------------
# Живой вызов провайдера
# ---------------------------------------------------------------------------

def _build_payload(settings: Settings, subject: str, body: str) -> dict:
    return {
        "model": settings.llm_model,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": USER_TEMPLATE.format(subject=subject, body=body),
            },
        ],
        "temperature": settings.llm_temperature,
        "max_tokens": settings.llm_max_tokens,
        "stream": False,
    }


def _request_completion(settings: Settings, payload: dict) -> dict:
    url = settings.llm_base_url.rstrip("/") + "/chat/completions"

    headers = {"Content-Type": "application/json"}
    if settings.llm_api_key:
        headers["Authorization"] = f"Bearer {settings.llm_api_key}"

    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )

    with urllib.request.urlopen(request, timeout=settings.llm_timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def classify(subject: str, body: str, settings: Settings) -> ClassifyResult:
    """Одна попытка классификации. Исключений наружу не бросает."""
    if settings.llm_mode != "live":
        return _demo_result(settings.demo_scenario, subject, body)

    if not settings.llm_api_key and not settings.is_local_provider:
        return ClassifyResult(ok=False, error=ERR_NO_KEY, detail="LLM_API_KEY не задан")

    payload = _build_payload(settings, subject, body)

    try:
        data = _request_completion(settings, payload)
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            return ClassifyResult(ok=False, error=ERR_NO_KEY, detail=f"HTTP {error.code}")
        if error.code == 429:
            return ClassifyResult(ok=False, error=ERR_RATE_LIMIT, detail="HTTP 429")
        return ClassifyResult(ok=False, error=ERR_PROVIDER, detail=f"HTTP {error.code}")
    except (TimeoutError, socket.timeout):
        return ClassifyResult(ok=False, error=ERR_TIMEOUT, detail="нет ответа вовремя")
    except urllib.error.URLError as error:
        reason = str(getattr(error, "reason", "сеть"))
        if "timed out" in reason.lower():
            return ClassifyResult(ok=False, error=ERR_TIMEOUT, detail="нет ответа вовремя")
        return ClassifyResult(ok=False, error=ERR_NETWORK, detail=reason[:120])
    except json.JSONDecodeError:
        return ClassifyResult(ok=False, error=ERR_BAD_RESPONSE, detail="ответ не JSON")

    try:
        content = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        return ClassifyResult(ok=False, error=ERR_BAD_RESPONSE, detail="непривычная структура ответа")

    return parse_response(content or "")
