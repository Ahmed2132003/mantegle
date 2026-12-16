#!/usr/bin/env python
"""Django's command line entry point for the Mantegle render server (P45A)."""
import os
import sys


def main():
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    try:
        from django.core.management import execute_from_command_line
    except ImportError as exc:  # pragma: no cover - only when Django is missing
        raise SystemExit(
            "Django is not installed in this environment. Run: pip install -r server/requirements.txt"
        ) from exc
    execute_from_command_line(sys.argv)


if __name__ == "__main__":
    main()
