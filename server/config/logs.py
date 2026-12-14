"""Structured logging (P46): one JSON object per line, and a request id on every response.

A host's log viewer can then filter by `request_id` or `event` instead of regexing free text, and a 500 can be tied back to
the exact request that caused it.
"""
import json
import logging
import time
import uuid

REQUEST_HEADER = "HTTP_X_REQUEST_ID"
RESPONSE_HEADER = "X-Request-ID"


class JsonFormatter(logging.Formatter):
    """Renders a log record as one JSON line. `extra={"fields": {...}}` entries are merged in as they are."""

    def format(self, record):
        payload = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(record.created)) + "Z",
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key, value in (getattr(record, "fields", None) or {}).items():
            payload[key] = value
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False)


class RequestIdMiddleware:
    """Gives every request an id (the caller's, or a new one), logs one line when it finishes, and echoes the id back."""

    def __init__(self, get_response):
        self.get_response = get_response
        self.log = logging.getLogger("mantegle.request")

    def __call__(self, request):
        request_id = request.META.get(REQUEST_HEADER) or uuid.uuid4().hex
        request.request_id = request_id
        started = time.monotonic()
        response = self.get_response(request)
        response[RESPONSE_HEADER] = request_id
        self.log.info(
            "request",
            extra={
                "fields": {
                    "event": "request",
                    "request_id": request_id,
                    "method": request.method,
                    "path": request.path,
                    "status": response.status_code,
                    "ms": round((time.monotonic() - started) * 1000, 1),
                }
            },
        )
        return response
