import React from 'react';
import type { ParsedLatexContact, ParsedLatexCv } from '../../utils/latexLiveSync';
import { DEFAULT_CV_STYLE, type CvStyleConfig } from '../../utils/cvStyleLayer';
import {
  FaEnvelopeIcon,
  FaGithubIcon,
  FaLinkIcon,
  FaLinkedinIcon,
  FaPhoneIcon,
} from './CvLatexIcons';

export interface CvPaperPreviewProps {
  data: ParsedLatexCv;
  compact?: boolean;
  styleConfig?: CvStyleConfig;
}

function renderContactIcon(kind: ParsedLatexContact['kind']) {
  switch (kind) {
    case 'phone':
      return <FaPhoneIcon />;
    case 'email':
      return <FaEnvelopeIcon />;
    case 'linkedin':
      return <FaLinkedinIcon />;
    case 'github':
      return <FaGithubIcon />;
    case 'link':
      return <FaLinkIcon />;
    default:
      return null;
  }
}

/**
 * Formatted read-only ATS CV sheet preview matching d:\C.V\Latex\cv(1)(1).tex
 * layout, Computer Modern serif font, exact FontAwesome 5 icons, and anti-split sections.
 */
export const CvPaperPreview: React.FC<CvPaperPreviewProps> = ({
  data,
  compact = false,
  styleConfig = DEFAULT_CV_STYLE,
}) => {
  const contacts = data.contacts || [];

  return (
    <div
      className={`t-cv-preview-frame t-cv-latex-sheet t-cv-layout--${styleConfig.layout} t-cv-font--${styleConfig.font}`}
      style={{
        padding: compact ? '20px 24px' : '26px 32px',
      }}
    >
      {/* Centered Header matching cv(1)(1).tex */}
      <div className="t-cv-latex-header">
        <div className="t-cv-latex-name" style={{ fontSize: compact ? 19 : 21 }}>
          {data.fullName}
        </div>
        {data.headlineLine && <div className="t-cv-latex-location">{data.headlineLine}</div>}
        {contacts.length > 0 ? (
          <div className="t-cv-latex-contact-bar">
            {contacts.map((c, idx) => (
              <React.Fragment key={`${c.kind}_${idx}`}>
                <span className="t-cv-latex-contact-item">
                  {renderContactIcon(c.kind)}
                  {c.href ? (
                    <a
                      href={c.href}
                      target="_blank"
                      rel="noreferrer"
                      className="t-cv-latex-contact-link"
                    >
                      {c.label}
                    </a>
                  ) : (
                    <span>{c.label}</span>
                  )}
                </span>
              </React.Fragment>
            ))}
          </div>
        ) : (
          <div className="t-cv-latex-contact-bar">{data.contactLine}</div>
        )}
      </div>

      {/* Profile */}
      <div className="t-cv-latex-section">
        <div className="t-cv-latex-section-title">Profile</div>
        <p className="t-cv-latex-profile-body">{data.summary}</p>
        {data.coreCompetencies && (
          <div style={{ marginTop: 6, fontSize: 11.2, lineHeight: 1.4 }}>
            <strong>Core Competencies:</strong> {data.coreCompetencies}
          </div>
        )}
      </div>

      {/* Professional Experience */}
      {data.experiences.length > 0 && (
        <div className="t-cv-latex-section">
          <div className="t-cv-latex-section-title">Professional Experience</div>
          {data.experiences.map((exp, idx) => (
            <div key={idx} className="t-cv-latex-entry">
              <div className="t-cv-latex-subheading-row">
                <div style={{ fontWeight: 700, fontSize: 11.6 }}>
                  {exp.role}
                  {exp.company ? `, ${exp.company}` : ''}
                </div>
                <div style={{ fontWeight: 700, fontSize: 11.1, whiteSpace: 'nowrap' }}>
                  {exp.dates}
                </div>
              </div>
              {exp.location && (
                <div style={{ fontStyle: 'italic', fontSize: 10.8, marginBottom: 3 }}>{exp.location}</div>
              )}
              {exp.roleIntro && (
                <p className="t-cv-latex-profile-body" style={{ marginTop: 3, marginBottom: 4 }}>
                  {exp.roleIntro}
                </p>
              )}
              {exp.bullets.length > 0 && (
                <>
                  {!/instructor/i.test(exp.role) && (
                    <div style={{ fontWeight: 700, fontSize: 11.2, marginTop: 2, marginBottom: 2 }}>
                      Key achievements:
                    </div>
                  )}
                  {exp.bullets.map((b, bi) => (
                    <React.Fragment key={bi}>
                      <div className="t-cv-latex-bullet">
                        <span style={{ fontWeight: 700 }}>•</span>
                        <span>
                          {b}
                          {exp.bulletLinks?.[bi] && (
                            <>
                              {' '}
                              <a
                                href={exp.bulletLinks[bi]}
                                target="_blank"
                                rel="noreferrer"
                                className="t-cv-latex-contact-link"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
                              >
                                Link <FaLinkIcon size="0.72em" />
                              </a>
                            </>
                          )}
                        </span>
                      </div>
                      {exp.bulletStacks?.[bi] && (
                        <div className="t-cv-latex-subbullet">
                          <span>◦</span>
                          <span>Stack: {exp.bulletStacks[bi]}</span>
                        </div>
                      )}
                    </React.Fragment>
                  ))}
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Projects */}
      {data.projects.length > 0 && (
        <div className="t-cv-latex-section">
          <div className="t-cv-latex-section-title">Projects</div>
          {data.projects.map((pr, idx) => (
            <div key={idx} className="t-cv-latex-entry">
              <div className="t-cv-latex-subheading-row" style={{ marginBottom: 2 }}>
                <div style={{ fontSize: 11.4 }}>
                  <strong>{pr.name}</strong>
                  {pr.tech && (
                    <>
                      {' | '}
                      <em>{pr.tech}</em>
                    </>
                  )}
                  {pr.link && (
                    <>
                      {' | '}
                      <a
                        href={pr.link}
                        target="_blank"
                        rel="noreferrer"
                        className="t-cv-latex-contact-link"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
                      >
                        Link <FaLinkIcon size="0.72em" />
                      </a>
                    </>
                  )}
                </div>
                {pr.dates && (
                  <div style={{ fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap' }}>{pr.dates}</div>
                )}
              </div>
              {(pr.bullets && pr.bullets.length > 0 ? pr.bullets : [pr.summary]).map((b, bi) => (
                <div key={bi} className="t-cv-latex-bullet">
                  <span style={{ fontWeight: 700 }}>•</span>
                  <span>{b}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Technical Skills */}
      {data.skillRows.length > 0 && (
        <div className="t-cv-latex-section">
          <div className="t-cv-latex-section-title">Technical Skills</div>
          <div style={{ paddingLeft: 10, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {data.skillRows.map((row, idx) => (
              <div key={idx} style={{ fontSize: 11.2, lineHeight: 1.4, textAlign: 'justify' }}>
                <strong>{row.label}:</strong> {row.value}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Education */}
      {data.education.length > 0 && (
        <div className="t-cv-latex-section">
          <div className="t-cv-latex-section-title">Education</div>
          {data.education.map((ed, idx) => (
            <div key={idx} className="t-cv-latex-entry">
              <div className="t-cv-latex-subheading-row">
                <div style={{ fontWeight: 700, fontSize: 11.5 }}>{ed.title}</div>
                {ed.dates && <div style={{ fontWeight: 700, fontSize: 11.1 }}>{ed.dates}</div>}
              </div>
              <div style={{ fontStyle: 'italic', fontSize: 11 }}>{ed.subtitle}</div>
              {ed.grade && <div style={{ fontSize: 11, marginTop: 2 }}>Grade: {ed.grade}</div>}
            </div>
          ))}
        </div>
      )}

      {/* Certificates */}
      {data.certs.length > 0 && (
        <div className="t-cv-latex-section">
          <div className="t-cv-latex-section-title">Certificates</div>
          {data.certs.map((c, idx) => (
            <div key={idx} style={{ fontSize: 11.2, lineHeight: 1.4, marginBottom: 3 }}>
              {c}
            </div>
          ))}
        </div>
      )}

      {/* Languages */}
      {data.languages && (
        <div className="t-cv-latex-section">
          <div className="t-cv-latex-section-title">Languages</div>
          <div style={{ fontSize: 11.2, lineHeight: 1.45 }}>{data.languages}</div>
        </div>
      )}

      {/* User-Added Custom Sections */}
      {(data.customSections || []).map((cs, csIdx) => (
        <div key={`${cs.title}_${csIdx}`} className="t-cv-latex-section">
          <div className="t-cv-latex-section-title">{cs.title}</div>
          {cs.items.map((item, itIdx) => (
            <div key={itIdx} className="t-cv-latex-entry">
              {(item.title || item.right) && (
                <div className="t-cv-latex-subheading-row">
                  <div style={{ fontWeight: 700, fontSize: 11.5 }}>{item.title}</div>
                  {item.right && <div style={{ fontWeight: 700, fontSize: 11.1 }}>{item.right}</div>}
                </div>
              )}
              {(item.subtitle || item.subright) && (
                <div className="t-cv-latex-subheading-row" style={{ fontStyle: 'italic', fontSize: 11 }}>
                  <div>{item.subtitle}</div>
                  <div>{item.subright}</div>
                </div>
              )}
              {item.text && <p className="t-cv-latex-profile-body">{item.text}</p>}
              {item.bullets.map((b, bi) => (
                <div key={bi} className="t-cv-latex-bullet">
                  <span style={{ fontWeight: 700 }}>•</span>
                  <span>{b}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
};
