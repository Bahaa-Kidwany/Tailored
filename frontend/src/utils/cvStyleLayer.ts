export type CvLayoutId = 'classic' | 'modern_left' | 'executive' | 'minimal_clean';
export type CvFontId = 'classic_cm' | 'charter' | 'fira_sans' | 'roboto' | 'source_sans';

export interface CvStyleConfig {
  layout: CvLayoutId;
  font: CvFontId;
}

const STORAGE_KEY = 'tailored_cv_style_v1';

export const DEFAULT_CV_STYLE: CvStyleConfig = {
  layout: 'classic',
  font: 'classic_cm',
};

export const CV_LAYOUT_OPTIONS: Array<{ id: CvLayoutId; label: string; hint: string }> = [
  { id: 'classic', label: 'Classic', hint: 'Centered header, small-caps rules (cv(1)(1).tex)' },
  { id: 'modern_left', label: 'Modern Left', hint: 'Left-aligned header, slate-navy section bars' },
  { id: 'executive', label: 'Executive', hint: 'Centered header, bold editorial rules' },
  { id: 'minimal_clean', label: 'Minimalist', hint: 'Left-aligned header, subtle hairline rules' },
];

export const CV_FONT_OPTIONS: Array<{ id: CvFontId; label: string }> = [
  { id: 'classic_cm', label: 'Computer Modern' },
  { id: 'charter', label: 'Charter Serif' },
  { id: 'fira_sans', label: 'Fira Sans' },
  { id: 'roboto', label: 'Roboto' },
  { id: 'source_sans', label: 'Source Sans' },
];

export function loadCvStyleConfig(): CvStyleConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_CV_STYLE;
    const parsed = JSON.parse(raw) as Partial<CvStyleConfig>;
    const validLayout = CV_LAYOUT_OPTIONS.some((o) => o.id === parsed.layout)
      ? (parsed.layout as CvLayoutId)
      : 'classic';
    const validFont = CV_FONT_OPTIONS.some((o) => o.id === parsed.font)
      ? (parsed.font as CvFontId)
      : 'classic_cm';
    return { layout: validLayout, font: validFont };
  } catch {
    return DEFAULT_CV_STYLE;
  }
}

export function saveCvStyleConfig(style: CvStyleConfig): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(style));
  } catch {
    // ignore storage errors
  }
}

const FONT_PACKAGE_MAP: Record<CvFontId, string> = {
  classic_cm: '',
  charter: '\\usepackage{charter}',
  fira_sans: '\\usepackage[sfdefault]{FiraSans}',
  roboto: '\\usepackage[sfdefault]{roboto}',
  source_sans: '\\usepackage[default]{sourcesanspro}',
};

const SECTION_FORMAT_MAP: Partial<Record<CvLayoutId, string>> = {
  modern_left:
    '\\titleformat{\\section}{\n  \\vspace{-2pt}\\raggedright\\large\\bfseries\n}{}{0em}{}[\\color{MidnightBlue}\\titlerule \\vspace{10pt}\\nopagebreak]',
  executive:
    '\\titleformat{\\section}{\n  \\vspace{-2pt}\\scshape\\raggedright\\Large\\bfseries\n}{}{0em}{}[\\color{black}\\titlerule \\vspace{10pt}\\nopagebreak]',
  minimal_clean:
    '\\titleformat{\\section}{\n  \\vspace{-2pt}\\raggedright\\large\\bfseries\n}{}{0em}{}[\\color{Gray}\\titlerule \\vspace{10pt}\\nopagebreak]',
};

/**
 * Pure presentation/styling post-processor for exported .tex files.
 * Never mutates the canonical LaTeX source observed by AI agents.
 */
export function applyCvStyleLayerClient(canonicalLatex: string, style: CvStyleConfig): string {
  if (style.layout === 'classic' && style.font === 'classic_cm') {
    return canonicalLatex;
  }

  let out = canonicalLatex;
  const styleComment = `% TAILORED_STYLE: layout=${style.layout} font=${style.font}\n`;
  if (/^% TAILORED_STYLE:.*\n/m.test(out)) {
    out = out.replace(/^% TAILORED_STYLE:.*\n/m, styleComment);
  } else {
    out = styleComment + out;
  }

  const fontPkg = FONT_PACKAGE_MAP[style.font];
  if (fontPkg && !out.includes(fontPkg)) {
    out = out.replace(/(\\documentclass[^\n]*\n)/, `$1${fontPkg}\n`);
  }

  const secFmt = SECTION_FORMAT_MAP[style.layout];
  if (secFmt) {
    out = out.replace(
      /\\titleformat\{\\section\}\{[\s\S]*?\}\{\}\{0em\}\{\}\[[\s\S]*?\]/,
      secFmt
    );
  }

  if (style.layout === 'modern_left' || style.layout === 'minimal_clean') {
    out = out.replace(
      /\\begin\{center\}([\s\S]*?)\\end\{center\}/,
      '\\begin{flushleft}$1\\end{flushleft}'
    );
  }

  return out;
}
