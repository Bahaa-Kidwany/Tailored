import type { CareerPersona, UserProfilePayload } from '../services/profileApi';

export interface ParsedLatexContact {
  kind: 'phone' | 'email' | 'linkedin' | 'github' | 'link' | 'other';
  label: string;
  href?: string;
}

export interface ParsedLatexSkillRow {
  label: string;
  value: string;
}

export interface ParsedLatexExperience {
  role: string;
  company: string;
  dates: string;
  location: string;
  roleIntro?: string;
  bullets: string[];
  bulletStacks?: Record<number, string>;
  bulletLinks?: Record<number, string>;
}

export interface ParsedLatexProject {
  name: string;
  tech?: string;
  dates?: string;
  link?: string;
  summary: string;
  bullets?: string[];
}

export interface ParsedLatexEducation {
  title: string;
  subtitle: string;
  dates?: string;
  location?: string;
  grade?: string;
  gradProject?: ParsedLatexProject;
}

export interface ParsedLatexCustomItem {
  title?: string;
  right?: string;
  subtitle?: string;
  subright?: string;
  bullets: string[];
  text?: string;
}

export interface ParsedLatexCustomSection {
  title: string;
  items: ParsedLatexCustomItem[];
}

export interface LatexSyntaxWarning {
  line: number;
  message: string;
}

export interface ParsedLatexCv {
  fullName: string;
  headlineLine: string;
  contactLine: string;
  contacts?: ParsedLatexContact[];
  summary: string;
  coreCompetencies?: string;
  skillRows: ParsedLatexSkillRow[];
  experiences: ParsedLatexExperience[];
  flatBullets: string[];
  projects: ParsedLatexProject[];
  education: ParsedLatexEducation[];
  certs: string[];
  languages: string;
  customSections?: ParsedLatexCustomSection[];
  warnings: LatexSyntaxWarning[];
}

export interface LatexLineDiff {
  lineNumber: number;
  kind: 'added' | 'modified' | 'removed';
  oldLine?: string;
  newLine?: string;
}

export interface BuildCanonicalLatexParams {
  profile: UserProfilePayload;
  activePersona?: CareerPersona;
  phoneDisplay: string;
  locationLabel: string;
  summaryText: string;
  bullets: string[];
}

export function escapeLatex(raw: string): string {
  return (raw || '')
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/&/g, '\\&')
    .replace(/%/g, '\\%')
    .replace(/\$/g, '\\$')
    .replace(/#/g, '\\#')
    .replace(/_/g, '\\_')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}');
}

function stripUnescapedComment(line: string): string {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '%' && (i === 0 || line[i - 1] !== '\\')) {
      return line.slice(0, i);
    }
  }
  return line;
}

function readBracedArg(source: string, startIndex: number): { value: string; nextIndex: number } | null {
  let i = startIndex;
  while (i < source.length && /\s/.test(source[i])) i += 1;
  if (source[i] !== '{') return null;

  let depth = 0;
  const contentStart = i + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\' && i + 1 < source.length) {
      i += 2;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          value: source.slice(contentStart, i),
          nextIndex: i + 1,
        };
      }
    }
    i += 1;
  }
  return null;
}

function unwrapCommand(source: string, command: string, argIndex: number = 0): string {
  let out = source;
  const needle = `\\${command}`;
  let safety = 0;

  while (safety < 60) {
    safety += 1;
    const idx = out.indexOf(needle);
    if (idx === -1) break;
    const afterCmd = idx + needle.length;
    if (afterCmd < out.length && /[a-zA-Z]/.test(out[afterCmd])) {
      // Command prefix matched a longer macro name; skip safely by temporarily breaking out
      break;
    }

    let cursor = afterCmd;
    const args: string[] = [];
    let failed = false;
    for (let a = 0; a <= argIndex; a += 1) {
      const parsed = readBracedArg(out, cursor);
      if (!parsed) {
        failed = true;
        break;
      }
      args.push(parsed.value);
      cursor = parsed.nextIndex;
    }
    if (failed) break;

    const chosen = args[argIndex] ?? '';
    out = out.slice(0, idx) + chosen + out.slice(cursor);
  }
  return out;
}

export function unescapeLatex(raw: string): string {
  if (!raw) return '';
  let text = raw
    .replace(/\\textbackslash\{\}/g, '\\')
    .replace(/\\vspace\*?\{[^}]*\}/g, '')
    .replace(/\\hspace\*?\{[^}]*\}/g, ' ')
    .replace(/\\needspace\{[^}]*\}/g, '')
    .replace(/\\nopagebreak(?:\[\d+\])?/g, '')
    .replace(/\\begin\{minipage\}(?:\[[^\]]*\])?\{[^{}]*\}/g, '')
    .replace(/\\end\{minipage\}/g, '')
    .replace(/\\(noindent|par)\b/g, ' ')
    .replace(/\\textbar\b/g, '|')
    .replace(/\\;/g, ' ')
    .replace(/\\raisebox\{[^}]*\}(?:\{[^}]*\}|\\[a-zA-Z]+\*?)?/g, '')
    .replace(/\\raisebox[^\s\\{}]+\\height\\?/g, '')
    .replace(/\\fa[A-Za-z0-9]+\*?\\?/g, '')
    .replace(/\\(resumeSubHeadingListStart|resumeSubHeadingListEnd|resumeItemListStart|resumeItemListEnd|resumeSubheading|resumeProjectHeading|newline)\b/g, ' ')
    .replace(/\\(begin|end)\{(samepage|justify|center|itemize)\}(?:\[[^\]]*\])?/g, '')
    .replace(/\$\|\$/g, '|')
    .replace(/\\cdot\b/g, '·');

  text = unwrapCommand(text, 'href', 1);
  for (const cmd of ['textbf', 'emph', 'underline', 'textit', 'textrm', 'texttt', 'textnormal', 'small', 'normalsize', 'scriptsize', 'huge', 'Huge', 'text']) {
    text = unwrapCommand(text, cmd, 0);
  }

  return text
    .replace(/\\(Huge|huge|large|Large|small|normalsize|scriptsize|footnotesize|scshape|bfseries|itshape|raggedright|centering)\b/g, '')
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\_/g, '_')
    .replace(/\\\$/g, '$')
    .replace(/\\#/g, '#')
    .replace(/\\\{/g, '{')
    .replace(/\\\}/g, '}')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/\\\\/g, ' ')
    .replace(/\\(?=\s|$)/g, ' ')
    .replace(/~/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function wrapKeepTogetherClient(lines: string[], trailingSpace = '8pt'): string[] {
  if (lines.length === 0) return [];
  return [
    '\\noindent\\begin{minipage}{\\textwidth}',
    ...lines,
    `\\end{minipage}\\par\\vspace{${trailingSpace}}`,
    '',
  ];
}

export function buildCanonicalCvLatex({
  profile,
  activePersona,
  phoneDisplay,
  locationLabel,
  summaryText,
  bullets,
}: BuildCanonicalLatexParams): string {
  const fullName = escapeLatex(profile.personal_info.full_name || 'Candidate');
  const roleTitle = escapeLatex(activePersona?.target_title || 'AI & Data Engineer');
  const email = escapeLatex(profile.personal_info.primary_email || '');
  const linkedinUrl = escapeLatex(profile.personal_info.links.linkedin || 'https://linkedin.com/in/candidate');
  const linkedinDisplay = escapeLatex(
    (profile.personal_info.links.linkedin || 'linkedin.com/in/candidate').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
  );
  const githubUrl = escapeLatex(profile.personal_info.links.github || 'https://github.com/candidate');
  const githubDisplay = escapeLatex(
    (profile.personal_info.links.github || 'github.com/candidate').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
  );
  const phoneClean = escapeLatex(phoneDisplay.replace(/\s+/g, ''));

  const contactBar = [
    `\\raisebox{-0.1\\height}\\faPhone\\ ${phoneClean}`,
    email ? `\\href{mailto:${email}}{\\raisebox{-0.2\\height}\\faEnvelope\\  \\underline{${email}}}` : '',
    `\\href{${linkedinUrl}}{\\raisebox{-0.2\\height}\\faLinkedin\\ \\underline{${linkedinDisplay}}}`,
    `\\href{${githubUrl}}{\\raisebox{-0.2\\height}\\faGithub\\ \\underline{${githubDisplay}}}`,
  ]
    .filter(Boolean)
    .join(' ~ ');

  const skills = activePersona?.skills_and_tools;
  const skillLines: string[] = [];
  if (skills) {
    if (skills.core_skills.length > 0) {
      skillLines.push(`\\textbf{Core Competencies:} ${escapeLatex(skills.core_skills.join(', '))} \\\\`);
    }
    if (skills.programming_languages.length > 0) {
      skillLines.push(`\\textbf{Programming Languages \\& Core:} ${escapeLatex(skills.programming_languages.join(', '))} \\\\`);
    }
    if (skills.frameworks_and_libraries.length > 0) {
      skillLines.push(`\\textbf{Frameworks \\& AI:} ${escapeLatex(skills.frameworks_and_libraries.join(', '))} \\\\`);
    }
    if (skills.tools_and_platforms.length > 0) {
      skillLines.push(`\\textbf{Cloud, Databases \\& MLOps:} ${escapeLatex(skills.tools_and_platforms.join(', '))} \\\\`);
    }
  }

  const exps = activePersona?.experience_highlights || [];
  const expSections: string[] = [];
  if (exps.length > 0) {
    const expEntries = exps.map((exp, expIdx) => {
      const roleBullets =
        exps.length === 1
          ? bullets.length >= exp.achievements.length
            ? bullets
            : [...bullets, ...exp.achievements.slice(bullets.length)]
          : [bullets[expIdx] ?? exp.achievements[0], ...exp.achievements.slice(1)].filter(Boolean);
      const items = (roleBullets.length > 0 ? roleBullets : exp.achievements)
        .map((b) => `    \\resumeItem{${escapeLatex(b)}}`)
        .join('\n');
      return [
        '    \\resumeSubheading',
        `      {${escapeLatex(exp.role)}, ${escapeLatex(exp.company)}}{${escapeLatex(exp.start_date)} -- ${escapeLatex(exp.end_date)}}`,
        `      {${escapeLatex(exp.location || locationLabel)}}{{}}`,
        '    \\textbf{Key achievements:}',
        '      \\resumeItemListStart',
        '            \\vspace{10pt}',
        items,
        '      \\resumeItemListEnd',
      ];
    });
    const totalExpBullets = exps.reduce((acc, e) => acc + e.achievements.length, 0);
    if (exps.length <= 2 && totalExpBullets <= 10) {
      expSections.push(
        ...wrapKeepTogetherClient([
          '\\section{Professional Experience}',
          '  \\resumeSubHeadingListStart',
          ...expEntries.flatMap((eb, idx) => (idx < expEntries.length - 1 ? [...eb, '    \\vspace{10pt}'] : eb)),
          '  \\resumeSubHeadingListEnd',
        ])
      );
    } else {
      expSections.push(
        ...wrapKeepTogetherClient([
          '\\section{Professional Experience}',
          '  \\resumeSubHeadingListStart',
          ...expEntries[0],
          '  \\resumeSubHeadingListEnd',
        ])
      );
      for (const eb of expEntries.slice(1)) {
        expSections.push(...wrapKeepTogetherClient(['  \\resumeSubHeadingListStart', ...eb, '  \\resumeSubHeadingListEnd']));
      }
    }
  }

  const projects = activePersona?.featured_projects || [];
  const projectSections: string[] = [];
  if (projects.length > 0) {
    const projEntries = projects.map((pr) => [
      '      \\resumeProjectHeading',
      `         {\\textbf{${escapeLatex(pr.name)}} $|$ \\emph{${escapeLatex(pr.tech_stack.join(', '))}}}{}`,
      '          \\resumeItemListStart',
      `            \\resumeItem{${escapeLatex(pr.summary)}}`,
      '          \\resumeItemListEnd',
    ]);
    if (projects.length <= 2) {
      projectSections.push(
        ...wrapKeepTogetherClient([
          '\\section{Projects}',
          '    \\vspace{10pt}',
          '    \\resumeSubHeadingListStart',
          ...projEntries.flatMap((pb, idx) => (idx < projEntries.length - 1 ? [...pb, '          \\vspace{10pt}'] : pb)),
          '    \\resumeSubHeadingListEnd',
        ])
      );
    } else {
      projectSections.push(
        ...wrapKeepTogetherClient([
          '\\section{Projects}',
          '    \\vspace{10pt}',
          '    \\resumeSubHeadingListStart',
          ...projEntries[0],
          '    \\resumeSubHeadingListEnd',
        ])
      );
      for (const pb of projEntries.slice(1)) {
        projectSections.push(...wrapKeepTogetherClient(['    \\resumeSubHeadingListStart', ...pb, '    \\resumeSubHeadingListEnd']));
      }
    }
  }

  const eduLines = (profile.education || []).map(
    (ed) =>
      `    \\resumeSubheading\n      {${escapeLatex(ed.degree)}${ed.field_of_study ? ` - ${escapeLatex(ed.field_of_study)}` : ''}}{${escapeLatex(String(ed.graduation_year || ''))}}\n      {${escapeLatex(ed.institution)}}{${escapeLatex(locationLabel)}}`
  );
  const eduGrade = profile.education?.[0]?.grade_or_gpa ? `  Grade: ${escapeLatex(profile.education[0].grade_or_gpa)}` : '';

  const certEntries = (activePersona?.certifications || []).map((c) => [
    '  \\resumeSubHeadingListStart',
    '    \\resumeSubheading',
    `      {${escapeLatex(c.issuer)}}{{}}`,
    `      {${escapeLatex(c.name)}}{${escapeLatex(c.issue_date || '')}}`,
    '  \\resumeSubHeadingListEnd',
  ]);

  const langLines = (profile.languages || []).flatMap((l, idx, arr) => [
    `\\textbf{${escapeLatex(l.language)}:} \\textit{${escapeLatex(l.proficiency)}}`,
    ...(idx < arr.length - 1 ? ['\\newline', '\\newline'] : []),
  ]);

  const customSectionLines: string[] = [];
  for (const cs of profile.custom_sections || []) {
    const inner: string[] = [`\\section{${escapeLatex(cs.section_title)}}`];
    if (cs.items && cs.items.length > 0) {
      inner.push('  \\resumeSubHeadingListStart');
      for (const it of cs.items) {
        if (it.subtitle || it.date || it.location_or_link) {
          inner.push(
            `    \\resumeSubheading{${escapeLatex(it.title)}}{${escapeLatex(it.date || '')}}{${escapeLatex(it.subtitle || '')}}{${escapeLatex(it.location_or_link || '')}}`
          );
        } else {
          inner.push(`    \\item \\textbf{${escapeLatex(it.title)}}`);
        }
        const bList = it.bullet_points && it.bullet_points.length > 0 ? it.bullet_points : it.description ? [it.description] : [];
        if (bList.length > 0) {
          inner.push('    \\resumeItemListStart');
          for (const b of bList) inner.push(`      \\resumeItem{${escapeLatex(b)}}`);
          inner.push('    \\resumeItemListEnd');
        }
      }
      inner.push('  \\resumeSubHeadingListEnd');
    } else if (cs.content_text) {
      inner.push('  \\resumeItemListStart');
      for (const line of cs.content_text.split('\n').filter((x) => x.trim())) {
        inner.push(`    \\resumeItem{${escapeLatex(line.trim())}}`);
      }
      inner.push('  \\resumeItemListEnd');
    }
    customSectionLines.push(...wrapKeepTogetherClient(inner));
  }

  return [
    '%-------------------------',
    '% Resume in Latex (cv(1)(1).tex layout)',
    '%------------------------',
    '',
    '\\documentclass[letterpaper,11pt]{article}',
    '',
    '\\usepackage{ragged2e}',
    '\\usepackage{latexsym}',
    '\\usepackage[empty]{fullpage}',
    '\\usepackage{titlesec}',
    '\\usepackage{marvosym}',
    '\\usepackage[usenames,dvipsnames]{color}',
    '\\usepackage{verbatim}',
    '\\usepackage{enumitem}',
    '\\usepackage[hidelinks]{hyperref}',
    '\\usepackage{fancyhdr}',
    '\\usepackage[english]{babel}',
    '\\usepackage{tabularx}',
    '\\usepackage{fontawesome5}',
    '\\usepackage{multicol}',
    '\\usepackage{needspace}',
    '\\setlength{\\multicolsep}{-3.0pt}',
    '\\setlength{\\columnsep}{-1pt}',
    '\\input{glyphtounicode}',
    '',
    '\\pagestyle{fancy}',
    '\\fancyhf{}',
    '\\fancyfoot{}',
    '\\renewcommand{\\headrulewidth}{0pt}',
    '\\renewcommand{\\footrulewidth}{0pt}',
    '',
    '% Adjust margins',
    '\\addtolength{\\oddsidemargin}{-0.6in}',
    '\\addtolength{\\evensidemargin}{-0.5in}',
    '\\addtolength{\\textwidth}{1.19in}',
    '\\addtolength{\\topmargin}{-.7in}',
    '\\addtolength{\\textheight}{1.4in}',
    '',
    '\\urlstyle{same}',
    '\\raggedbottom',
    '\\raggedright',
    '\\setlength{\\tabcolsep}{0in}',
    '',
    '% Anti-Split & Anti-Orphan Pagination Guards',
    '\\widowpenalty=10000',
    '\\clubpenalty=10000',
    '\\displaywidowpenalty=10000',
    '',
    '% Sections formatting',
    '\\titleformat{\\section}{',
    '  \\vspace{-4pt}\\scshape\\raggedright\\large\\bfseries',
    '}{}{0em}{}[\\color{black}\\titlerule \\vspace{10pt}\\nopagebreak]',
    '',
    '\\pdfgentounicode=1',
    '',
    '% Custom commands',
    '\\newcommand{\\resumeItem}[1]{\\item\\small{{#1 \\vspace{-2pt}}}}',
    '\\newcommand{\\resumeSubheading}[4]{',
    '  \\needspace{4\\baselineskip}',
    '  \\vspace{-2pt}\\item',
    '    \\begin{tabular*}{1.0\\textwidth}[t]{l@{\\extracolsep{\\fill}}r}',
    '      \\textbf{#1} & \\textbf{\\small #2} \\\\',
    '      \\textit{\\small#3} & \\textit{\\small #4} \\\\',
    '    \\end{tabular*}\\vspace{-7pt}',
    '}',
    '\\newcommand{\\resumeProjectHeading}[2]{',
    '    \\needspace{4\\baselineskip}',
    '    \\item',
    '    \\begin{tabular*}{1.001\\textwidth}{l@{\\extracolsep{\\fill}}r}',
    '      \\small#1 & \\textbf{\\small #2}\\\\',
    '    \\end{tabular*}\\vspace{-7pt}',
    '}',
    '\\renewcommand\\labelitemi{$\\vcenter{\\hbox{\\tiny$\\bullet$}}$}',
    '\\renewcommand\\labelitemii{$\\vcenter{\\hbox{\\tiny$\\bullet$}}$}',
    '\\newcommand{\\resumeSubHeadingListStart}{\\begin{itemize}[leftmargin=0.0in, label={}]}',
    '\\newcommand{\\resumeSubHeadingListEnd}{\\end{itemize}}',
    '\\newcommand{\\resumeItemListStart}{\\begin{itemize}}',
    '\\newcommand{\\resumeItemListEnd}{\\end{itemize}\\vspace{10pt}}',
    '',
    '\\begin{document}',
    '',
    '\\begin{center}',
    `    {\\huge  ${fullName} | ${roleTitle}} \\\\ \\vspace{10pt}`,
    `   ${escapeLatex(locationLabel)} \\\\ \\vspace{10pt}`,
    `    \\small ${contactBar}`,
    '    \\vspace{10pt}',
    '\\end{center}',
    '',
    ...wrapKeepTogetherClient([
      '\\section{Profile}',
      '\\begin{justify}',
      `\\textbf{${roleTitle}} ${escapeLatex(summaryText)}`,
      '\\end{justify}',
    ]),
    ...expSections,
    ...projectSections,
    ...(skillLines.length > 0
      ? wrapKeepTogetherClient([
          '\\section{Technical Skills}',
          '\\begin{itemize}[leftmargin=0.15in, label={}]',
          '    \\normalsize{\\item{',
          ...skillLines.flatMap((sl, idx) => (idx < skillLines.length - 1 ? [sl, '\\vspace{6pt}'] : [sl])),
          '    }}',
          '\\end{itemize}',
        ])
      : []),
    ...(eduLines.length > 0
      ? wrapKeepTogetherClient([
          '\\section{Education}',
          '  \\resumeSubHeadingListStart',
          ...eduLines,
          '  \\resumeSubHeadingListEnd',
          ...(eduGrade ? [eduGrade] : []),
        ])
      : []),
    ...(certEntries.length > 0 ? wrapKeepTogetherClient(['\\section{Certificates}', ...certEntries.flat()]) : []),
    ...(langLines.length > 0 ? wrapKeepTogetherClient(['\\section{Languages}', ...langLines]) : []),
    ...customSectionLines,
    '\\end{document}',
  ].join('\n');
}

export function lintLatexSource(tex: string): LatexSyntaxWarning[] {
  const warnings: LatexSyntaxWarning[] = [];
  const lines = tex.split('\n');
  let braceBalance = 0;
  const envStack: Array<{ name: string; line: number }> = [];

  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const line = stripUnescapedComment(rawLine);

    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '\\' && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === '{') braceBalance += 1;
      else if (ch === '}') {
        braceBalance -= 1;
        if (braceBalance < 0) {
          warnings.push({ line: lineNo, message: 'Unexpected closing brace }' });
          braceBalance = 0;
        }
      } else if (ch === '&' && !/\\(begin|end)\{(tabular|array|align)/.test(line)) {
        warnings.push({ line: lineNo, message: 'Unescaped & — write \\& in LaTeX text' });
        break;
      }
    }

    const beginMatch = line.match(/\\begin\{([a-zA-Z*]+)\}/g);
    if (beginMatch) {
      beginMatch.forEach((m) => {
        const name = m.slice(7, -1);
        envStack.push({ name, line: lineNo });
      });
    }

    const endMatch = line.match(/\\end\{([a-zA-Z*]+)\}/g);
    if (endMatch) {
      endMatch.forEach((m) => {
        const name = m.slice(5, -1);
        const last = envStack[envStack.length - 1];
        if (!last || last.name !== name) {
          warnings.push({ line: lineNo, message: `\\end{${name}} does not match open environment` });
        } else {
          envStack.pop();
        }
      });
    }
  });

  if (braceBalance > 0) {
    warnings.push({ line: lines.length, message: `${braceBalance} unclosed { brace(s)` });
  }
  if (envStack.length > 0) {
    const top = envStack[envStack.length - 1];
    warnings.push({ line: top.line, message: `Unclosed \\begin{${top.name}}` });
  }

  return warnings.slice(0, 4);
}

function splitLatexSections(tex: string): Map<string, string> {
  const sections = new Map<string, string>();
  const lines = tex.split('\n');
  let activeKey = '__preamble__';
  let buffer: string[] = [];

  for (const rawLine of lines) {
    const clean = stripUnescapedComment(rawLine)
      .replace(/\\begin\{document\}|\\end\{document\}/g, '')
      .trimEnd();
    const secIdx = clean.indexOf('\\section');
    if (secIdx !== -1 && (secIdx === 0 || /\s/.test(clean[secIdx - 1]))) {
      const arg = readBracedArg(clean, secIdx + '\\section'.length);
      if (arg) {
        sections.set(activeKey, buffer.join('\n').trim());
        activeKey = unescapeLatex(arg.value).toLowerCase();
        const trailing = clean.slice(arg.nextIndex).trim();
        buffer = trailing ? [trailing] : [];
        continue;
      }
    }
    buffer.push(clean);
  }
  sections.set(activeKey, buffer.join('\n').trim());
  return sections;
}

function findSectionBody(sections: Map<string, string>, keywords: string[]): string | null {
  for (const [key, body] of sections.entries()) {
    if (key === '__preamble__') continue;
    if (keywords.some((kw) => key.includes(kw))) {
      return body;
    }
  }
  return null;
}

function extractItemsFromBlock(block: string): string[] {
  const items: string[] = [];
  const lines = block.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.includes('\\resumeItem')) {
      const idx = line.indexOf('\\resumeItem');
      const arg = readBracedArg(line, idx + '\\resumeItem'.length);
      if (arg) {
        const txt = unescapeLatex(arg.value);
        if (txt) items.push(txt);
        continue;
      }
    }

    const itemMatch = line.match(/^\\item(?:\[[^\]]*\])?\s+(.+)$/);
    if (itemMatch) {
      const txt = unescapeLatex(itemMatch[1]);
      if (txt) items.push(txt);
    }
  }
  return items;
}

function extractMacroFourArgs(line: string, macro: string): string[] | null {
  const idx = line.indexOf(`\\${macro}`);
  if (idx === -1) return null;
  let cursor = idx + macro.length + 1;
  const args: string[] = [];
  for (let a = 0; a < 4; a += 1) {
    const parsed = readBracedArg(line, cursor);
    if (!parsed) break;
    args.push(unescapeLatex(parsed.value));
    cursor = parsed.nextIndex;
  }
  return args.length >= 2 ? args : null;
}

export function parseLatexToCv(tex: string, fallback: ParsedLatexCv): ParsedLatexCv {
  const warnings = lintLatexSource(tex);
  const sections = splitLatexSections(tex);

  // Header parsing (including structured FontAwesome 5 contacts)
  let fullName = fallback.fullName;
  let headlineLine = fallback.headlineLine;
  let contactLine = fallback.contactLine;
  let contacts: ParsedLatexContact[] | undefined = fallback.contacts;
  const centerMatch = tex.match(/\\begin\{center\}([\s\S]*?)\\end\{center\}/);
  if (centerMatch) {
    const rawCenter = centerMatch[1];
    const centerLines = rawCenter
      .split('\n')
      .map((l) => unescapeLatex(stripUnescapedComment(l)))
      .filter(Boolean);
    if (centerLines[0]) fullName = centerLines[0];
    if (centerLines[1]) headlineLine = centerLines[1];
    if (centerLines.length >= 3) contactLine = centerLines.slice(2).join(' · ');

    const parsedContacts: ParsedLatexContact[] = [];
    const contactChunks = rawCenter
      .split(/\n/)
      .slice(2)
      .join(' ')
      .split('~')
      .map((c) => c.trim())
      .filter((c) => unescapeLatex(c).length > 0);

    for (const chunk of contactChunks) {
      const label = unescapeLatex(chunk);
      if (!label) continue;
      const hrefMatch = chunk.match(/\\href\{([^{}]+)\}/);
      let href = hrefMatch ? hrefMatch[1].trim() : undefined;
      if (href && href.includes('@') && !href.startsWith('mailto:') && !href.startsWith('http')) {
        href = `mailto:${href}`;
      }
      if (/\\faPhone/i.test(chunk)) {
        parsedContacts.push({ kind: 'phone', label, href });
      } else if (/\\faEnvelope/i.test(chunk) || label.includes('@')) {
        parsedContacts.push({ kind: 'email', label, href: href || `mailto:${label}` });
      } else if (/\\faLinkedin/i.test(chunk) || (href && /linkedin\.com/i.test(href))) {
        parsedContacts.push({ kind: 'linkedin', label, href });
      } else if (/\\faGithub/i.test(chunk) || (href && /github\.com/i.test(href))) {
        parsedContacts.push({ kind: 'github', label, href });
      } else {
        parsedContacts.push({ kind: href ? 'link' : 'other', label, href });
      }
    }
    if (parsedContacts.length > 0) {
      contacts = parsedContacts;
    }
  }

  // Summary parsing (strip \text{...} and split Core Competencies if present)
  const sumRaw = findSectionBody(sections, ['summary', 'profile', 'about']);
  let summary = fallback.summary;
  let coreCompetencies: string | undefined = fallback.coreCompetencies;
  if (sumRaw) {
    const cleanedSum = sumRaw
      .replace(/\\begin\{justify\}|\\end\{justify\}|\\begin\{samepage\}|\\end\{samepage\}|\\begin\{minipage\}(?:\[[^\]]*\])?\{[^{}]*\}|\\end\{minipage\}/g, '')
      .replace(/\\noindent\b/g, '');
    const compSplit = cleanedSum.split(/\\textbf\{Core Competencies:?\}/i);
    const bioPart = compSplit[0] || '';
    const parsedBio = bioPart
      .split('\n')
      .map((l) => unescapeLatex(l))
      .filter(Boolean)
      .join(' ');
    if (parsedBio) summary = parsedBio;
    if (compSplit[1]) {
      const compText = unescapeLatex(compSplit[1]);
      if (compText) coreCompetencies = compText;
    }
  }

  // Technical Skills parsing
  const skillRaw = findSectionBody(sections, ['skill', 'competenc']);
  let skillRows = fallback.skillRows;
  if (skillRaw) {
    const parsedRows: ParsedLatexSkillRow[] = [];
    for (const rawLine of skillRaw.split('\n')) {
      const trimmed = rawLine.trim();
      const boldMatch = trimmed.match(/\\textbf\{([^}]+)\}\s*(.+)/);
      if (boldMatch) {
        const label = unescapeLatex(boldMatch[1]).replace(/:$/, '').trim();
        const value = unescapeLatex(boldMatch[2]).replace(/^[:\s]+/, '').trim();
        if (label && value) parsedRows.push({ label, value });
      }
    }
    if (parsedRows.length > 0) skillRows = parsedRows;
  }

  // Experience parsing (supports role intro paragraph, nested Stack items, and inline Links)
  const expRaw = findSectionBody(sections, ['experience', 'work', 'career']);
  let experiences = fallback.experiences;
  if (expRaw) {
    const lines = expRaw.split('\n');
    const collected: ParsedLatexExperience[] = [];
    let current: ParsedLatexExperience | null = null;
    let inItemList = false;

    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;

      if (trimmed.includes('\\resumeSubheading')) {
        const windowStr = lines.slice(i, i + 4).join(' ');
        const args = extractMacroFourArgs(windowStr, 'resumeSubheading');
        if (args) {
          if (current) collected.push(current);
          inItemList = false;
          if (args[0].includes(',') && (!args[3] || args[3] === '')) {
            const parts = args[0].split(',');
            current = {
              role: parts[0]?.trim() || 'Engineer',
              company: parts.slice(1).join(',').trim() || 'Company',
              dates: args[1] || '',
              location: args[2] || '',
              bullets: [],
              bulletStacks: {},
              bulletLinks: {},
            };
          } else {
            current = {
              role: args[0] || 'Engineer',
              company: args[1] || 'Company',
              dates: args[2] || '',
              location: args[3] || '',
              bullets: [],
              bulletStacks: {},
              bulletLinks: {},
            };
          }
          continue;
        }
      }

      if (trimmed.includes('\\resumeItemListStart')) {
        inItemList = true;
        continue;
      }
      if (trimmed.includes('\\resumeItemListEnd')) {
        inItemList = false;
        continue;
      }

      if (current && !inItemList && !trimmed.startsWith('\\') && !trimmed.includes('Key achievements')) {
        const introLine = unescapeLatex(trimmed);
        if (introLine.length > 20) {
          current.roleIntro = current.roleIntro ? `${current.roleIntro} ${introLine}` : introLine;
          continue;
        }
      }

      if (current && /\\item\s*\\textbf\{Stack:/i.test(trimmed)) {
        const stackVal = unescapeLatex(trimmed.replace(/\\item\s*/i, '')).replace(/^Stack:\s*/i, '').trim();
        if (stackVal && current.bullets.length > 0) {
          current.bulletStacks = current.bulletStacks || {};
          current.bulletStacks[current.bullets.length - 1] = stackVal;
        }
        continue;
      }

      const items = extractItemsFromBlock(trimmed);
      if (items.length > 0) {
        if (!current) {
          current = {
            role: fallback.experiences[0]?.role || 'Experience',
            company: fallback.experiences[0]?.company || '',
            dates: fallback.experiences[0]?.dates || '',
            location: fallback.experiences[0]?.location || '',
            bullets: [],
            bulletStacks: {},
            bulletLinks: {},
          };
        }
        const linkMatch = trimmed.match(/\\href\{(https?:\/\/[^{}]+)\}\{Link\b/i);
        const idx = current.bullets.length;
        current.bullets.push(items[0].replace(/\s*Link\s*$/, '').trim());
        if (linkMatch) {
          current.bulletLinks = current.bulletLinks || {};
          current.bulletLinks[idx] = linkMatch[1];
        }
      }
    }
    if (current) collected.push(current);
    if (collected.length > 0) {
      experiences = collected;
    }
  }

  const flatBullets = experiences.flatMap((e) => e.bullets).filter(Boolean);

  // Projects parsing (supports dates, inline Link, and separate bullets)
  const projRaw = findSectionBody(sections, ['project']);
  let projects = fallback.projects;
  if (projRaw) {
    const parsedProjects: ParsedLatexProject[] = [];
    const lines = projRaw.split('\n');
    let activeProj: ParsedLatexProject | null = null;

    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (trimmed.includes('\\resumeProjectHeading')) {
        const windowStr = lines.slice(i, i + 3).join(' ');
        const args = extractMacroFourArgs(windowStr, 'resumeProjectHeading');
        if (args) {
          if (activeProj) parsedProjects.push(activeProj);
          const linkMatch = windowStr.match(/\\href\{(https?:\/\/[^{}]+)\}\{Link\b/i);
          const nameParts = args[0]
            .split('|')
            .map((s) => s.trim())
            .filter((s) => s.toLowerCase() !== 'link');
          activeProj = {
            name: nameParts[0] || args[0],
            tech: nameParts[1] || undefined,
            dates: args[1] || undefined,
            link: linkMatch ? linkMatch[1] : undefined,
            summary: '',
            bullets: [],
          };
          continue;
        }
      }
      const items = extractItemsFromBlock(trimmed);
      if (items.length > 0 && activeProj) {
        activeProj.bullets = activeProj.bullets || [];
        activeProj.bullets.push(items[0]);
        activeProj.summary = activeProj.summary ? `${activeProj.summary} ${items[0]}` : items[0];
      }
    }
    if (activeProj) parsedProjects.push(activeProj);
    if (parsedProjects.length > 0) projects = parsedProjects;
  }

  // Education parsing (supports dates, location, Grade, and Graduation Project)
  const eduRaw = findSectionBody(sections, ['education']);
  let education = fallback.education;
  if (eduRaw) {
    const parsedEdu: ParsedLatexEducation[] = [];
    const lines = eduRaw.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].includes('\\resumeSubheading')) {
        const args = extractMacroFourArgs(lines.slice(i, i + 4).join(' '), 'resumeSubheading');
        if (args) {
          const rightPart = [args[2], args[3]].filter(Boolean).join(' · ');
          parsedEdu.push({
            title: args[0],
            subtitle: [args[1], rightPart].filter(Boolean).join(' · '),
            dates: args[1] || undefined,
            location: args[3] || undefined,
          });
        }
      }
    }
    const gradeMatch = eduRaw.match(/Grade:\s*([^\n\\}]+)/i);
    if (gradeMatch && parsedEdu.length > 0) {
      parsedEdu[0].grade = unescapeLatex(gradeMatch[1]);
    }
    if (parsedEdu.length > 0) education = parsedEdu;
  }

  // Certificates & Languages parsing (handles both combined and separate sections)
  const certRaw = findSectionBody(sections, ['certif']);
  const langRaw = findSectionBody(sections, ['language']);
  let certs = fallback.certs;
  let languages = fallback.languages;

  if (certRaw) {
    const rawLines = certRaw.split('\n');
    const nextCerts: string[] = [];
    for (let i = 0; i < rawLines.length; i += 1) {
      const trimmed = rawLines[i].trim();
      if (!trimmed || /^\\(resumeSubHeadingListStart|resumeSubHeadingListEnd|begin|end|noindent)\b/.test(trimmed)) {
        continue;
      }
      if (trimmed.includes('\\resumeSubheading')) {
        const args = extractMacroFourArgs(rawLines.slice(i, i + 4).join(' '), 'resumeSubheading');
        while (i + 1 < rawLines.length && rawLines[i + 1].trim().startsWith('{')) {
          i += 1;
        }
        if (args) {
          const entry = [args[2] || args[0], args[2] && args[0] ? args[0] : '', args[3]]
            .filter(Boolean)
            .join(' · ');
          if (entry) nextCerts.push(entry);
          continue;
        }
      }
      const cleanLine = unescapeLatex(trimmed);
      if (cleanLine && !/^languages\s*:/i.test(cleanLine)) {
        nextCerts.push(cleanLine);
      } else if (/^languages\s*:/i.test(cleanLine)) {
        languages = cleanLine.replace(/^languages\s*:/i, '').trim();
      }
    }
    if (nextCerts.length > 0) certs = nextCerts;
  }

  if (langRaw && langRaw !== certRaw) {
    const cleanedLangs = langRaw
      .split('\n')
      .map((l) => unescapeLatex(l))
      .filter((l) => Boolean(l) && !/^(begin|end|needspace|noindent)\b/i.test(l))
      .map((l) => l.replace(/^languages\s*:\s*/i, '').trim())
      .filter(Boolean);
    if (cleanedLangs.length > 0) {
      languages = cleanedLangs.join(', ');
    }
  }

  // Custom Sections parsing (any \section{...} not matching standard sections)
  const standardKeys = ['__preamble__', 'summary', 'profile', 'about', 'skill', 'competenc', 'experience', 'work', 'career', 'project', 'education', 'certif', 'language'];
  const customSections: ParsedLatexCustomSection[] = [];
  for (const [secKey, secBody] of sections.entries()) {
    if (standardKeys.some((k) => secKey.includes(k))) continue;
    const displayTitle = secKey
      .split(/\s+/)
      .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ''))
      .join(' ');
    const items: ParsedLatexCustomItem[] = [];
    const lines = secBody.split('\n');
    let activeItem: ParsedLatexCustomItem | null = null;
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (trimmed.includes('\\resumeSubheading')) {
        const args = extractMacroFourArgs(lines.slice(i, i + 4).join(' '), 'resumeSubheading');
        if (args) {
          if (activeItem) items.push(activeItem);
          activeItem = {
            title: args[0],
            right: args[1] || undefined,
            subtitle: args[2] || undefined,
            subright: args[3] || undefined,
            bullets: [],
          };
          continue;
        }
      }
      const bullets = extractItemsFromBlock(trimmed);
      if (bullets.length > 0) {
        if (!activeItem) activeItem = { bullets: [] };
        activeItem.bullets.push(...bullets);
      }
    }
    if (activeItem) items.push(activeItem);
    if (items.length === 0) {
      const plain = secBody
        .split('\n')
        .map((l) => unescapeLatex(l))
        .filter(Boolean)
        .join(' ');
      if (plain) items.push({ bullets: [], text: plain });
    }
    if (items.length > 0) {
      customSections.push({ title: displayTitle, items });
    }
  }

  return {
    fullName,
    headlineLine,
    contactLine,
    contacts,
    summary,
    coreCompetencies,
    skillRows,
    experiences,
    flatBullets: flatBullets.length > 0 ? flatBullets : fallback.flatBullets,
    projects,
    education,
    certs,
    languages,
    customSections: customSections.length > 0 ? customSections : fallback.customSections,
    warnings,
  };
}

export function appendCustomSectionToLatex(
  tex: string,
  sectionTitle: string,
  opts: { subtitle?: string; date?: string; bullets: string[] }
): string {
  const titleEsc = escapeLatex(sectionTitle.trim());
  if (!titleEsc) return tex;

  const inner: string[] = [`\\section{${titleEsc}}`];
  if (opts.subtitle || opts.date) {
    inner.push('  \\resumeSubHeadingListStart');
    inner.push(
      `    \\resumeSubheading{${escapeLatex(opts.subtitle || titleEsc)}}{${escapeLatex(opts.date || '')}}{}{}`
    );
    if (opts.bullets.length > 0) {
      inner.push('      \\resumeItemListStart');
      for (const b of opts.bullets.filter((x) => x.trim())) {
        inner.push(`        \\resumeItem{${escapeLatex(b.trim())}}`);
      }
      inner.push('      \\resumeItemListEnd');
    }
    inner.push('  \\resumeSubHeadingListEnd');
  } else if (opts.bullets.length > 0) {
    inner.push('  \\resumeItemListStart');
    for (const b of opts.bullets.filter((x) => x.trim())) {
      inner.push(`    \\resumeItem{${escapeLatex(b.trim())}}`);
    }
    inner.push('  \\resumeItemListEnd');
  }

  const block = wrapKeepTogetherClient(inner, '8pt').join('\n');
  const endIdx = tex.lastIndexOf('\\end{document}');
  if (endIdx === -1) {
    return `${tex.trimEnd()}\n\n${block}\n`;
  }
  return `${tex.slice(0, endIdx).trimEnd()}\n\n${block}\n${tex.slice(endIdx)}`;
}

export function computeLatexLineDiff(
  baseTex: string,
  currentTex: string
): { diffs: LatexLineDiff[]; modifiedLineNumbers: Set<number>; changedCount: number } {
  const baseLines = baseTex.split('\n');
  const currLines = currentTex.split('\n');
  const maxLen = Math.max(baseLines.length, currLines.length);
  const diffs: LatexLineDiff[] = [];
  const modifiedLineNumbers = new Set<number>();

  for (let i = 0; i < maxLen; i += 1) {
    const oldLine = baseLines[i];
    const newLine = currLines[i];
    if (oldLine === undefined && newLine !== undefined) {
      if (newLine.trim().length > 0) {
        diffs.push({ lineNumber: i + 1, kind: 'added', newLine });
        modifiedLineNumbers.add(i + 1);
      }
    } else if (oldLine !== undefined && newLine === undefined) {
      if (oldLine.trim().length > 0) {
        diffs.push({ lineNumber: i + 1, kind: 'removed', oldLine });
      }
    } else if (oldLine !== undefined && newLine !== undefined && oldLine.trimEnd() !== newLine.trimEnd()) {
      diffs.push({ lineNumber: i + 1, kind: 'modified', oldLine, newLine });
      modifiedLineNumbers.add(i + 1);
    }
  }

  return {
    diffs,
    modifiedLineNumbers,
    changedCount: diffs.length,
  };
}
