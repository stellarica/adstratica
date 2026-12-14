"""Shared opaque-box API, Playwright, and Poppler PDF verification helpers."""

from .api_client import AdstraticaApiClient, SSEEvent
from .pdf_helper import (
    PdfInspection,
    assert_pdf_contains,
    assert_pdf_excludes,
    assert_pdf_non_blank,
    verify_pdf_bytes,
)
from .playwright_helper import (
    PageErrorTracker,
    expect_clean_page,
    launch_chromium,
    locate,
    login_owner_ui,
    new_context_and_page,
    probe_webgl_headless,
    wait_for_canvas_non_blank,
    wait_for_settled,
)

__all__ = [
    "AdstraticaApiClient",
    "PageErrorTracker",
    "PdfInspection",
    "SSEEvent",
    "assert_pdf_contains",
    "assert_pdf_excludes",
    "assert_pdf_non_blank",
    "expect_clean_page",
    "launch_chromium",
    "locate",
    "login_owner_ui",
    "new_context_and_page",
    "probe_webgl_headless",
    "verify_pdf_bytes",
    "wait_for_canvas_non_blank",
    "wait_for_settled",
]
