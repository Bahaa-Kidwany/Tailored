import re
from typing import Tuple

from app.ai.formatters.latex_template import unwrap_paragraph_text_macros

VALID_CV_LAYOUTS: Tuple[str, ...] = ("classic", "modern_left", "executive", "minimal_clean")
VALID_CV_FONTS: Tuple[str, ...] = ("classic_cm", "charter", "fira_sans", "roboto", "source_sans")

_FONT_PACKAGE_MAP = {
    "classic_cm": "",
    "charter": r"\usepackage{charter}",
    "fira_sans": r"\usepackage[sfdefault]{FiraSans}",
    "roboto": r"\usepackage[sfdefault]{roboto}",
    "source_sans": r"\usepackage[default]{sourcesanspro}",
}

_SECTION_FORMAT_MAP = {
    "modern_left": (
        r"\titleformat{\section}{" + "\n"
        r"  \vspace{-2pt}\raggedright\large\bfseries" + "\n"
        r"}{}{0em}{}[\color{MidnightBlue}\titlerule \vspace{10pt}\nopagebreak]"
    ),
    "executive": (
        r"\titleformat{\section}{" + "\n"
        r"  \vspace{-2pt}\scshape\raggedright\Large\bfseries" + "\n"
        r"}{}{0em}{}[\color{black}\titlerule \vspace{10pt}\nopagebreak]"
    ),
    "minimal_clean": (
        r"\titleformat{\section}{" + "\n"
        r"  \vspace{-2pt}\raggedright\large\bfseries" + "\n"
        r"}{}{0em}{}[\color{Gray}\titlerule \vspace{10pt}\nopagebreak]"
    ),
}


def apply_cv_style_layer(
    canonical_latex: str,
    layout: str = "classic",
    font: str = "classic_cm",
) -> str:
    """
    Pure presentation/styling layer applied AFTER all AI agent edits and validations.
    Never alters section content, anti-split minipage blocks, Profile justification,
    custom sections, or FontAwesome 5 icons.
    """
    eff_layout = layout if layout in VALID_CV_LAYOUTS else "classic"
    eff_font = font if font in VALID_CV_FONTS else "classic_cm"

    if eff_layout == "classic" and eff_font == "classic_cm":
        return canonical_latex

    out = canonical_latex

    # 1. Record style metadata comment for fallback PDF renderer
    style_comment = f"% TAILORED_STYLE: layout={eff_layout} font={eff_font}\n"
    if re.search(r"^% TAILORED_STYLE:.*\n", out, flags=re.MULTILINE):
        out = re.sub(r"^% TAILORED_STYLE:.*\n", style_comment, out, count=1, flags=re.MULTILINE)
    else:
        out = style_comment + out

    # 2. Inject font package right after \documentclass[...]
    font_pkg = _FONT_PACKAGE_MAP.get(eff_font, "")
    if font_pkg and font_pkg not in out:
        out = re.sub(
            r"(\\documentclass[^\n]*\n)",
            lambda m: m.group(1) + font_pkg + "\n",
            out,
            count=1,
        )

    # 3. Apply layout section rule & header alignment (only top header block)
    if eff_layout in _SECTION_FORMAT_MAP:
        out = re.sub(
            r"\\titleformat\{\\section\}\{[\s\S]*?\}\{\}\{0em\}\{\}\[[\s\S]*?\]",
            lambda _m: _SECTION_FORMAT_MAP[eff_layout],
            out,
            count=1,
        )

    if eff_layout in ("modern_left", "minimal_clean"):
        # Convert ONLY the first \begin{center}...\end{center} (the CV header) to flushleft
        out = re.sub(
            r"\\begin\{center\}([\s\S]*?)\\end\{center\}",
            lambda m: r"\begin{flushleft}" + m.group(1) + r"\end{flushleft}",
            out,
            count=1,
        )

    # 4. Invariant guard: never allow \text{...} to wrap Profile paragraph
    return unwrap_paragraph_text_macros(out)
