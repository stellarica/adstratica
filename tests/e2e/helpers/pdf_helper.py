"""Poppler (pdfinfo/pdftotext/pdftoppm) + PIL PDF structure and raster verifier."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re
import subprocess
from typing import Iterable

from PIL import Image, ImageStat


@dataclass(frozen=True)
class PdfInspection:
    path: Path
    pages: int
    pdf_version: str
    page_size: str
    text: str
    png_path: Path | None
    non_white_pixels: int
    pixel_stddev: float


def verify_pdf_bytes(
    pdf_bytes: bytes,
    out_dir: Path,
    *,
    name: str = "export.pdf",
    render_png: bool = True,
) -> PdfInspection:
    """Validate PDF magic bytes, metadata via pdfinfo, text via pdftotext, and raster via pdftoppm+PIL."""
    if not pdf_bytes.startswith(b"%PDF-"):
        raise AssertionError(f"Invalid PDF magic header: {pdf_bytes[:16]!r}")

    out_dir.mkdir(parents=True, exist_ok=True)
    pdf_path = out_dir / name
    pdf_path.write_bytes(pdf_bytes)

    info_proc = subprocess.run(
        ["pdfinfo", str(pdf_path)],
        capture_output=True,
        text=True,
        check=True,
    )
    pages_m = re.search(r"^Pages:\s+(\d+)", info_proc.stdout, re.MULTILINE)
    ver_m = re.search(r"^PDF version:\s+(.+)$", info_proc.stdout, re.MULTILINE)
    size_m = re.search(r"^Page size:\s+(.+)$", info_proc.stdout, re.MULTILINE)
    pages = int(pages_m.group(1)) if pages_m else 0
    if pages < 1:
        raise AssertionError(f"PDF has 0 pages according to pdfinfo:\n{info_proc.stdout}")

    txt_proc = subprocess.run(
        ["pdftotext", str(pdf_path), "-"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    )

    png_path: Path | None = None
    non_white = 0
    stddev = 0.0
    if render_png:
        prefix = out_dir / f"{pdf_path.stem}_page1"
        subprocess.run(
            ["pdftoppm", "-png", "-r", "72", "-singlefile", str(pdf_path), str(prefix)],
            capture_output=True,
            text=True,
            check=True,
        )
        png_path = Path(f"{prefix}.png")
        if not png_path.exists():
            raise AssertionError(f"pdftoppm did not produce expected PNG at {png_path}")
        with Image.open(png_path) as img:
            rgb = img.convert("RGB")
            pixel_iter = getattr(rgb, "get_flattened_data", rgb.getdata)()
            non_white = sum(1 for r, g, b in pixel_iter if r < 250 or g < 250 or b < 250)
            stat = ImageStat.Stat(img.convert("L"))
            stddev = float(stat.stddev[0])

    return PdfInspection(
        path=pdf_path,
        pages=pages,
        pdf_version=ver_m.group(1).strip() if ver_m else "",
        page_size=size_m.group(1).strip() if size_m else "",
        text=txt_proc.stdout,
        png_path=png_path,
        non_white_pixels=non_white,
        pixel_stddev=stddev,
    )


def assert_pdf_contains(inspection: PdfInspection, *tokens: str) -> None:
    for token in tokens:
        if token not in inspection.text:
            raise AssertionError(
                f"Expected token {token!r} missing from PDF text ({inspection.path}):\n{inspection.text[:500]}"
            )


def assert_pdf_excludes(inspection: PdfInspection, *tokens: Iterable[str] | str) -> None:
    flat: list[str] = []
    for item in tokens:
        if isinstance(item, str):
            flat.append(item)
        else:
            flat.extend(item)
    for token in flat:
        if token in inspection.text:
            raise AssertionError(
                f"Forbidden/hidden token {token!r} appeared in PDF text ({inspection.path})"
            )


def assert_pdf_non_blank(
    inspection: PdfInspection,
    *,
    min_non_white: int = 20,
    min_stddev: float = 1.0,
) -> None:
    if inspection.png_path is None:
        raise AssertionError("PDF was inspected with render_png=False")
    if inspection.non_white_pixels < min_non_white or inspection.pixel_stddev < min_stddev:
        raise AssertionError(
            f"PDF page 1 appears blank (non_white_pixels={inspection.non_white_pixels}, "
            f"stddev={inspection.pixel_stddev:.2f})"
        )
