"""Shared formatting for development outcome charts."""
import html
import math


def copy(en, ja):
    return (f'<span data-flow-copy="en" lang="en">{html.escape(en)}</span>'
            f'<span data-flow-copy="ja" lang="ja">{html.escape(ja)}</span>')




def _step(span):
    raw = max(span / 4, 1)
    power = 10 ** math.floor(math.log10(raw))
    return next(n * power for n in (1, 2, 2.5, 5, 10) if n * power >= raw)


def _percent(value, digits=0):
    if abs(value) < 0.5 * 10 ** -digits:
        value = 0
    return f"{value:+.{digits}f}%".replace("-", "−") if value else f"{0:.{digits}f}%"


