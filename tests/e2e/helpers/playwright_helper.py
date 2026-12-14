"""Playwright Chromium launcher, error-checking Page guard, ARIA+testid locators & WebGL helpers."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
import io
from typing import Any, Iterator, cast
from urllib.parse import urlparse

from PIL import Image, ImageStat
from playwright.sync_api import (
    Browser,
    BrowserContext,
    ConsoleMessage,
    Locator,
    Page,
    Playwright,
    Response,
    sync_playwright,
)

try:
    from config import E2EConfig
    from helpers.api_client import AdstraticaApiClient, next_isolated_cf_ip
except ImportError:  # pragma: no cover
    from ..config import E2EConfig
    from .api_client import AdstraticaApiClient, next_isolated_cf_ip


@dataclass
class PageErrorTracker:
    """Captures uncaught page errors, console errors, and HTTP >=500 responses."""

    page_errors: list[str] = field(default_factory=list)
    console_errors: list[str] = field(default_factory=list)
    server_5xx: list[str] = field(default_factory=list)

    def attach(self, page: Page) -> None:
        def _on_pageerror(err: Any) -> None:
            self.page_errors.append(str(err))

        def _on_console(msg: ConsoleMessage) -> None:
            if msg.type == "error":
                self.console_errors.append(msg.text)

        def _on_response(resp: Response) -> None:
            if resp.status >= 500:
                self.server_5xx.append(f"{resp.status} {resp.url}")

        page.on("pageerror", _on_pageerror)
        page.on("console", _on_console)
        page.on("response", _on_response)

    def clear(self) -> None:
        self.page_errors.clear()
        self.console_errors.clear()
        self.server_5xx.clear()

    def raise_if_unclean(
        self,
        *,
        allow_console_errors: bool = False,
        allow_5xx: bool = False,
    ) -> None:
        problems: list[str] = []
        if self.page_errors:
            problems.append(f"Uncaught pageerror(s): {self.page_errors}")
        if not allow_console_errors and self.console_errors:
            problems.append(f"Console error(s): {self.console_errors}")
        if not allow_5xx and self.server_5xx:
            problems.append(f"HTTP >=500 response(s): {self.server_5xx}")
        if problems:
            raise AssertionError(" | ".join(problems))


def launch_chromium(cfg: E2EConfig) -> tuple[Playwright, Browser]:
    """Launch explicit /usr/bin/chromium binary via Playwright."""
    pw = sync_playwright().start()
    try:
        browser = pw.chromium.launch(
            executable_path=cfg.chromium_path,
            headless=cfg.headless,
        )
    except Exception:
        pw.stop()
        raise
    return pw, browser


def new_context_and_page(
    browser: Browser,
    cfg: E2EConfig,
    *,
    mobile: bool = False,
    base_url: str | None = None,
    cf_ip: str | None = None,
) -> tuple[BrowserContext, Page, PageErrorTracker]:
    """Create a browser context & page with attached error listeners."""
    ctx_kwargs: dict[str, Any] = {
        "locale": "en-US",
        "base_url": base_url or cfg.base_url,
    }
    if cf_ip:
        ctx_kwargs["extra_http_headers"] = {"CF-Connecting-IP": cf_ip}
    if mobile:
        ctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            has_touch=True,
            **ctx_kwargs,
        )
    else:
        ctx = browser.new_context(
            viewport={"width": 1440, "height": 900},
            **ctx_kwargs,
        )
    ctx.set_default_timeout(cfg.timeout_ms)
    page = ctx.new_page()
    tracker = PageErrorTracker()
    tracker.attach(page)
    setattr(page, "_adstratica_error_tracker", tracker)
    return ctx, page, tracker


@contextmanager
def expect_clean_page(
    page: Page,
    tracker: PageErrorTracker | None = None,
    *,
    allow_console_errors: bool = False,
    allow_5xx: bool = False,
) -> Iterator[PageErrorTracker]:
    """Assert that zero pageerrors, console.errors, or >=500 responses occurred."""
    active = tracker or cast(PageErrorTracker | None, getattr(page, "_adstratica_error_tracker", None))
    if active is None:
        active = PageErrorTracker()
        active.attach(page)
    try:
        yield active
    finally:
        active.raise_if_unclean(
            allow_console_errors=allow_console_errors,
            allow_5xx=allow_5xx,
        )


def locate(
    page: Page,
    test_id: str,
    *,
    role: str | None = None,
    name: str | None = None,
    text: str | None = None,
) -> Locator:
    """Prefer data-testid locator, falling back cleanly to ARIA role/name or text when missing."""
    primary = page.get_by_test_id(test_id)
    if primary.count() > 0:
        return primary
    if role is not None:
        if name is not None:
            fb = page.get_by_role(cast(Any, role), name=name)
        else:
            fb = page.get_by_role(cast(Any, role))
        if fb.count() > 0:
            return fb
    if text is not None:
        fb_text = page.get_by_text(text)
        if fb_text.count() > 0:
            return fb_text
    return primary


def wait_for_settled(
    page: Page,
    *,
    target_test_id: str | None = None,
    timeout_ms: int = 15000,
) -> None:
    """Wait for DOM/network idle and shell/target readiness without blind sleeps."""
    page.wait_for_load_state("networkidle", timeout=timeout_ms)
    if target_test_id:
        page.get_by_test_id(target_test_id).wait_for(state="visible", timeout=timeout_ms)
    else:
        shell = page.locator(
            '[data-testid="app-shell"], nav[aria-label="Main navigation"], header button[aria-label="Sign out"]'
        ).locator("visible=true")
        shell.first.wait_for(state="visible", timeout=timeout_ms)


def wait_for_canvas_non_blank(
    page: Page,
    selector: str = "canvas",
    *,
    timeout_ms: int = 15000,
) -> dict[str, Any]:
    """Verify <canvas> has non-zero bounding box and non-uniform composited pixels."""
    canvas = page.locator(selector).first
    canvas.wait_for(state="visible", timeout=timeout_ms)
    box = canvas.bounding_box()
    if not box or box["width"] < 100 or box["height"] < 100:
        raise AssertionError(f"Canvas {selector!r} bounding box too small or missing: {box}")

    meta = page.evaluate(
        """(sel) => {
            const c = document.querySelector(sel);
            if (!c) return { ok: false, reason: 'missing' };
            const w = c.width || c.clientWidth;
            const h = c.height || c.clientHeight;
            if (!w || !h) return { ok: false, reason: 'zero_dimensions', w, h };
            const gl = c.getContext('webgl2') || c.getContext('webgl');
            const ctx2d = gl ? null : c.getContext('2d');
            return {
                ok: true,
                mode: gl ? 'webgl' : (ctx2d ? '2d' : 'unknown'),
                w,
                h,
            };
        }""",
        selector,
    )
    if not meta.get("ok"):
        raise AssertionError(f"Canvas {selector!r} invalid: {meta}")

    png_bytes = canvas.screenshot(timeout=timeout_ms)
    with Image.open(io.BytesIO(png_bytes)) as img:
        rgb = img.convert("RGB")
        stat = ImageStat.Stat(img.convert("L"))
        stddev = float(stat.stddev[0])
        extrema = rgb.getextrema()
        # Sample pixel diversity cleanly
        pixels = list(getattr(rgb, "get_flattened_data", rgb.getdata)())
        first_px = pixels[0] if pixels else (0, 0, 0)
        diff_count = sum(1 for px in pixels if px != first_px)

    if diff_count == 0 or stddev <= 0.0:
        raise AssertionError(
            f"Canvas {selector!r} appears blank/uniform "
            f"(diffCount={diff_count}, stddev={stddev:.3f}, extrema={extrema})"
        )
    return {
        "box": box,
        "mode": meta.get("mode"),
        "w": meta.get("w"),
        "h": meta.get("h"),
        "diffCount": diff_count,
        "stddev": round(stddev, 3),
    }


def login_owner_ui(
    page: Page,
    base_url: str,
    password: str,
    totp_secret: str | None = None,
    *,
    username: str = "owner",
    display_name: str = "Adstratica Owner",
    timeout_ms: int = 15000,
    use_cached_token: bool = True,
) -> None:
    """Authenticate through the Adstratica Web UI (or cached Bearer localStorage seed) and wait for shell."""
    norm_base = base_url.rstrip("/")
    shell_selector = (
        '[data-testid="app-shell"], '
        'nav[aria-label="Main navigation"], '
        'header button[aria-label="Sign out"]'
    )
    shell_locator = page.locator(shell_selector).locator("visible=true")

    if use_cached_token and not totp_secret:
        try:
            with AdstraticaApiClient(
                norm_base,
                timeout_s=max(1.0, timeout_ms / 1000.0),
                username=username,
                display_name=display_name,
                default_cf_ip=next_isolated_cf_ip(),
            ) as api:
                token = api.ensure_owner_session(
                    password,
                    username=username,
                    display_name=display_name,
                    use_cache=True,
                )
                parsed_base = urlparse(norm_base)
                parsed_cur = urlparse(page.url)
                same_origin = (parsed_cur.scheme, parsed_cur.netloc) == (parsed_base.scheme, parsed_base.netloc)
                if same_origin and shell_locator.count() > 0 and shell_locator.first.is_visible():
                    return
                if not same_origin:
                    seed_url = f"{norm_base}/__adstratica_e2e_seed__"
                    page.route(
                        seed_url,
                        lambda route: route.fulfill(
                            status=200,
                            content_type="text/html; charset=utf-8",
                            body="<!doctype html><html><body></body></html>",
                        ),
                    )
                    try:
                        page.goto(seed_url, wait_until="domcontentloaded", timeout=timeout_ms)
                        page.evaluate(
                            "(tok) => window.localStorage.setItem('adstratica.auth.token', tok)",
                            token,
                        )
                    finally:
                        page.unroute(seed_url)
                    page.goto(norm_base, wait_until="domcontentloaded", timeout=timeout_ms)
                else:
                    page.evaluate(
                        "(tok) => window.localStorage.setItem('adstratica.auth.token', tok)",
                        token,
                    )
                    page.reload(wait_until="domcontentloaded", timeout=timeout_ms)
                gate_or_shell_cached = page.locator(
                    f"{shell_selector}, "
                    "#setup-username, "
                    "#login-username, "
                    '[data-testid="auth-login-form"], '
                    'form input[type="password"]'
                ).locator("visible=true")
                gate_or_shell_cached.first.wait_for(state="visible", timeout=timeout_ms)
                if shell_locator.count() > 0 and shell_locator.first.is_visible():
                    return
                api.clear_cached_owner_session(norm_base, username)
        except Exception:
            pass

    page.goto(base_url, wait_until="domcontentloaded", timeout=timeout_ms)

    gate_or_shell = page.locator(
        f"{shell_selector}, "
        "#setup-username, "
        "#login-username, "
        '[data-testid="auth-login-form"], '
        'form input[type="password"]'
    ).locator("visible=true")
    gate_or_shell.first.wait_for(state="visible", timeout=timeout_ms)

    if shell_locator.count() > 0 and shell_locator.first.is_visible():
        return

    setup_username = page.locator("#setup-username").locator("visible=true")
    if setup_username.count() > 0:
        setup_username.first.fill(username)
        page.locator("#setup-display-name").first.fill(display_name)
        page.locator("#setup-password").first.fill(password)
        page.locator("#setup-confirm-password").first.fill(password)
        page.locator('form button[type="submit"]').first.click()
        shell_locator.first.wait_for(state="visible", timeout=timeout_ms)
        return

    login_username = page.locator("#login-username").locator("visible=true")
    login_password = page.locator("#login-password").locator("visible=true")
    if login_username.count() > 0 and login_password.count() > 0:
        login_username.first.fill(username)
        login_password.first.fill(password)
        submit_target = page.locator('form button[type="submit"]').locator("visible=true").first
    else:
        form = locate(page, "auth-login-form", role="form")
        if form.count() == 0:
            form = page.locator("form").first
        form.first.wait_for(state="visible", timeout=timeout_ms)
        user_input = form.locator('input:not([type="password"]):not([type="hidden"])')
        if user_input.count() > 0 and user_input.first.is_visible():
            user_input.first.fill(username)
        form.locator('input[type="password"]').first.fill(password)
        submit_target = form.locator('button[type="submit"]').first

    totp_pre_filled = False
    if totp_secret:
        totp_input = page.locator('#login-totp, [data-testid="auth-totp-input"]').locator("visible=true")
        if totp_input.count() == 0:
            totp_input = locate(page, "auth-totp-input", role="textbox", name="TOTP")
        if totp_input.count() > 0 and totp_input.first.is_visible():
            import pyotp

            totp_input.first.fill(pyotp.TOTP(totp_secret).now())
            totp_pre_filled = True

    tracker = cast(PageErrorTracker | None, getattr(page, "_adstratica_error_tracker", None))
    pre_console_len = len(tracker.console_errors) if tracker is not None else 0

    submit_target.click()

    if totp_secret and not totp_pre_filled:
        totp_or_shell = page.locator(
            f'{shell_selector}, #login-totp, [data-testid="auth-totp-input"]'
        ).locator("visible=true")
        totp_or_shell.first.wait_for(state="visible", timeout=timeout_ms)
        if shell_locator.count() == 0:
            totp_input = page.locator('#login-totp, [data-testid="auth-totp-input"]').locator("visible=true")
            if totp_input.count() == 0:
                totp_input = locate(page, "auth-totp-input", role="textbox", name="TOTP")
            if totp_input.count() > 0 and totp_input.first.is_visible():
                # Step-1 /auth/login intentionally returns 401 TOTP_REQUIRED in two-step 2FA UIs;
                # remove only that expected browser 401 resource log if step 2 is shown.
                if tracker is not None and len(tracker.console_errors) > pre_console_len:
                    expected_401 = "status of 401 (Unauthorized)"
                    for idx in range(pre_console_len, len(tracker.console_errors)):
                        if expected_401 in tracker.console_errors[idx]:
                            tracker.console_errors.pop(idx)
                            break
                import pyotp

                totp_input.first.fill(pyotp.TOTP(totp_secret).now())
                page.locator('button[type="submit"]').locator("visible=true").first.click()

    shell_locator.first.wait_for(state="visible", timeout=timeout_ms)


def probe_webgl_headless(
    chromium_path: str = "/usr/bin/chromium",
    *,
    timeout_ms: int = 15000,
) -> dict[str, Any]:
    """Run an offline headless Chromium + WebGL2 rendering self-test probe."""
    cfg = E2EConfig(chromium_path=chromium_path, headless=True, timeout_ms=timeout_ms)
    pw, browser = launch_chromium(cfg)
    ctx, page, tracker = new_context_and_page(browser, cfg, base_url="about:blank")
    try:
        with expect_clean_page(page, tracker):
            page.set_content(
                """
                <!doctype html>
                <html><body>
                  <canvas id="webgl-probe" width="320" height="240"></canvas>
                  <script>
                    const canvas = document.getElementById('webgl-probe');
                    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
                    window.__probeResult = { hasGl: Boolean(gl), renderer: null };
                    if (gl) {
                      gl.viewport(0, 0, 320, 240);
                      gl.clearColor(0.08, 0.14, 0.28, 1.0);
                      gl.clear(gl.COLOR_BUFFER_BIT);
                      const vs = gl.createShader(gl.VERTEX_SHADER);
                      gl.shaderSource(vs, 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }');
                      gl.compileShader(vs);
                      const fs = gl.createShader(gl.FRAGMENT_SHADER);
                      gl.shaderSource(
                        fs,
                        'precision mediump float; void main(){ gl_FragColor = vec4(0.22, 0.74, 0.97, 1.0); }'
                      );
                      gl.compileShader(fs);
                      const prog = gl.createProgram();
                      gl.attachShader(prog, vs);
                      gl.attachShader(prog, fs);
                      gl.linkProgram(prog);
                      gl.useProgram(prog);
                      const buf = gl.createBuffer();
                      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
                      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0.7, -0.7, -0.7, 0.7, -0.7]), gl.STATIC_DRAW);
                      const loc = gl.getAttribLocation(prog, 'p');
                      gl.enableVertexAttribArray(loc);
                      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
                      gl.drawArrays(gl.TRIANGLES, 0, 3);
                      window.__probeResult.renderer = gl.getParameter(gl.RENDERER);
                    }
                  </script>
                </body></html>
                """
            )
            probe_info = page.evaluate("window.__probeResult")
            if not probe_info or not probe_info.get("hasGl"):
                raise AssertionError(f"WebGL context unavailable in {chromium_path}: {probe_info}")
            canvas_stats = wait_for_canvas_non_blank(page, "#webgl-probe", timeout_ms=timeout_ms)
            if canvas_stats.get("diffCount", 0) <= 0:
                raise AssertionError(f"WebGL triangle render was uniform/blank: {canvas_stats}")
            return {"renderer": probe_info.get("renderer"), **canvas_stats}
    finally:
        ctx.close()
        browser.close()
        pw.stop()
