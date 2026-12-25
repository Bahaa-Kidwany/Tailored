import sys
from pathlib import Path

# Add backend to path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.ai.formatters.latex_template import (
    unwrap_paragraph_text_macros,
    enforce_mandatory_sections_in_latex,
    validate_mandatory_latex_sections,
)
from app.ai.formatters.latex_engine import sanitize_latex_content


def test_unwrap_profile_text_macro():
    """Verify that \\text{...} wrapping a profile paragraph inside justify is unwrapped."""
    raw_tex = (
        r"\begin{justify}" + "\n"
        r"\text{\textbf{Senior AI Engineer} Experienced in building resilient machine learning systems, "
        r"distributed training pipelines, and high-throughput microservices using PyTorch and FastAPI.}" + "\n"
        r"\end{justify}"
    )

    unwrapped = unwrap_paragraph_text_macros(raw_tex)

    assert r"\text{" not in unwrapped
    assert r"\begin{justify}" in unwrapped
    assert r"\textbf{Senior AI Engineer}" in unwrapped
    assert "Experienced in building resilient" in unwrapped
    assert unwrapped.endswith(r"\end{justify}")


def test_unwrap_nested_braces():
    r"""Verify that balanced brace counting works with nested macros like \href and \textbf."""
    nested_tex = (
        r"\section{Profile}" + "\n"
        r"\begin{justify}" + "\n"
        r"\text{\textbf{Lead Architect} Contributed to \href{https://github.com/project}{open source} "
        r"and published at \textbf{NeurIPS 2024}.}" + "\n"
        r"\end{justify}"
    )

    unwrapped = unwrap_paragraph_text_macros(nested_tex)

    assert r"\text{" not in unwrapped
    assert r"\href{https://github.com/project}{open source}" in unwrapped
    assert r"\textbf{NeurIPS 2024}" in unwrapped
    # Check brace balance: count of '{' must equal count of '}'
    assert unwrapped.count("{") == unwrapped.count("}")


def test_enforce_mandatory_sections_profile_no_text_wrapper():
    """Verify enforce_mandatory_sections_in_latex does not produce \\text{ in the injected profile."""
    minimal_latex = r"""
\documentclass[11pt]{article}
\begin{document}
\section{Education}
Cairo University
\end{document}
""".strip()

    repaired, notes = enforce_mandatory_sections_in_latex(minimal_latex, job_title="Senior ML Engineer")
    ok, missing = validate_mandatory_latex_sections(repaired)
    assert ok, f"Mandatory sections missing: {missing}"

    # Profile section must NOT wrap the paragraph in \text{
    assert r"\text{\textbf{Senior ML Engineer}" not in repaired
    assert r"\textbf{Senior ML Engineer}" in repaired


def test_sanitize_latex_unwraps_text_macro():
    """Verify sanitize_latex_content strips \\text{...} wrappers."""
    content = r"\begin{justify}\text{\textbf{Role} Bio text that is quite long and multi-sentence.}\end{justify}"
    cleaned = sanitize_latex_content(content)
    assert r"\text{" not in cleaned
    assert r"\textbf{Role}" in cleaned


def test_generated_latex_matches_cv_conventions_and_compiles(tmp_path: Path):
    """Verify cv(1)(1).tex layout, FA5 icons, anti-split minipage guards, custom sections, no \\text{} overflow, and tectonic compilation."""
    from app.schemas.user_profile import (
        UserProfile,
        PersonalInfo,
        ContactNumber,
        ResidenceAndMobility,
        Education,
        LanguageProficiency,
        CareerPersona,
        SkillsAndTools,
        ExperienceHighlight,
        FeaturedProject,
        Certification,
        CustomSection,
        CustomSectionItem,
    )
    from app.ai.formatters.latex_template import generate_base_latex_from_profile
    from app.ai.formatters.latex_engine import compile_latex, keeps_visual_structure
    from app.ai.tailor.prompts import TAILORING_SYSTEM_PROMPT, SELF_CRITIQUE_SYSTEM_PROMPT

    profile = UserProfile(
        personal_info=PersonalInfo(
            full_name="Bahaa Mahmoud Kidwany",
            primary_email="bahaa.kidwany@gmail.com",
            contact_numbers=[ContactNumber(country_code="EG", dial_code="+20", phone_number="1156222997", is_primary=True)],
            links={"linkedin": "https://linkedin.com/in/bahaa-kidwany", "github": "https://github.com/Bahaa-Kidwany"},
        ),
        residence_and_mobility=ResidenceAndMobility(current_residence={"city": "New Cairo", "country": "Egypt"}),
        education=[
            Education(
                institution="Egyptian E-Learning University",
                degree="Bachelor's Degree of Computer Science",
                field_of_study="Information Technology Department",
                graduation_year=2023,
                grade_or_gpa="3.11/4",
            )
        ],
        languages=[LanguageProficiency(language="Arabic", proficiency="Native"), LanguageProficiency(language="English", proficiency="Fluent")],
        career_personas=[
            CareerPersona(
                persona_id="ai_eng",
                target_title="AI Engineer",
                is_primary=True,
                seniority_level="Mid-Level",
                years_of_experience=3,
                summary_bio="AI Engineer with a proven track record in designing, building, and deploying Generative AI solutions, LLM-powered agents, and RAG systems across the full AI lifecycle.",
                skills_and_tools=SkillsAndTools(
                    core_skills=["LangChain", "Agentic RAG", "PyTorch", "TensorFlow"],
                    programming_languages=["Python", "TypeScript", "SQL"],
                    frameworks_and_libraries=["FastAPI", "Scikit-Learn"],
                    tools_and_platforms=["PostgreSQL", "Weaviate", "Docker", "Git"],
                ),
                experience_highlights=[
                    ExperienceHighlight(
                        company="Multiples",
                        role="Data Scientist & AI Engineer",
                        start_date="May 2025",
                        end_date="June 2026",
                        location="Cairo, Egypt",
                        achievements=["RAG Platform: Built local RAG and Financial Analyst Agent. [Stack: Weaviate, Ollama, Python]"],
                    )
                ],
                featured_projects=[
                    FeaturedProject(
                        name="Interactive Market Intelligence Platform",
                        tech_stack=["TypeScript", "Python", "PostgreSQL"],
                        summary="Architected interactive visualization platform for MENA investment trends.",
                        link="https://terminal.multiples.cc/login",
                    )
                ],
                certifications=[Certification(name="Google Data Analytics", issuer="Coursera", issue_date="Mar 2022")],
            )
        ],
        custom_sections=[
            CustomSection(
                id="cs_pub",
                section_title="Publications",
                section_type="items",
                items=[
                    CustomSectionItem(
                        id="pub_1",
                        title="Efficient Arabic RAG Architectures",
                        date="2026",
                        bullet_points=["Proposed hybrid dense-sparse retrieval reducing latency by 35%."],
                    )
                ],
            )
        ],
    )

    tex = generate_base_latex_from_profile(profile, job_title="AI Engineer")
    # 1. Exact preamble & font (Computer Modern default, letterpaper 11pt)
    assert r"\documentclass[letterpaper,11pt]{article}" in tex
    assert r"\nopagebreak]" in tex
    assert r"\widowpenalty=10000" in tex
    # 2. Exact FA5 icons
    for icon in (r"\faPhone", r"\faEnvelope", r"\faLinkedin", r"\faGithub", r"\faLink"):
        assert icon in tex
    # 3. Profile never wrapped in \text{...}
    assert r"\text{\textbf{" not in tex
    assert r"\begin{justify}" in tex
    # 4. Anti-split minipage guards & custom section
    assert r"\noindent\begin{minipage}{\textwidth}" in tex
    assert r"\section{Publications}" in tex
    assert keeps_visual_structure(tex, tex)

    # 5. Agents & prompts awareness
    for marker in ("minipage", r"\faPhone", r"\faLink", r"\text{"):
        assert marker in TAILORING_SYSTEM_PROMPT
    assert "Profile Anti-Overflow" in SELF_CRITIQUE_SYSTEM_PROMPT

    # 6. Compile with tectonic / fallback PDF
    (tmp_path / "cv.tex").write_text(tex, encoding="utf-8")
    status, notes, errors = compile_latex(tmp_path)
    assert status == "ok", f"Compilation failed: {errors}"
    assert (tmp_path / "cv.pdf").exists() and (tmp_path / "cv.pdf").stat().st_size > 1000


def test_zero_fabrication_headline_and_skills():
    """Verify resolve_verified_headline_title and generate_base_latex_from_profile never fake titles or unverified JD skills."""
    from app.schemas.user_profile import (
        UserProfile,
        PersonalInfo,
        ResidenceAndMobility,
        Education,
        CareerPersona,
        SkillsAndTools,
    )
    from app.ai.formatters.latex_template import (
        resolve_verified_headline_title,
        generate_base_latex_from_profile,
    )

    persona = CareerPersona(
        persona_id="ai_eng",
        target_title="AI Engineer",
        is_primary=True,
        seniority_level="Mid-Level",
        years_of_experience=3,
        summary_bio="Experienced in Python and RAG systems.",
        skills_and_tools=SkillsAndTools(core_skills=["Python"], programming_languages=["Python"]),
        experience_highlights=[],
        featured_projects=[],
        certifications=[],
    )
    profile = UserProfile(
        personal_info=PersonalInfo(full_name="Bahaa Kidwany", primary_email="bahaa@example.com"),
        residence_and_mobility=ResidenceAndMobility(current_residence={"city": "Cairo", "country": "Egypt"}),
        education=[Education(institution="EELU", degree="B.S.", field_of_study="CS", graduation_year=2023)],
        languages=[],
        career_personas=[persona],
    )

    # Unverified target title must NOT overwrite verified persona title
    assert resolve_verified_headline_title(persona, "Blockchain Architect") == "AI Engineer"
    # Backed by user_memories IS allowed
    assert (
        resolve_verified_headline_title(
            persona,
            "Blockchain Architect",
            user_memories=["My title is Blockchain Architect"],
        )
        == "Blockchain Architect"
    )

    tex = generate_base_latex_from_profile(
        profile,
        job_title="Blockchain Architect",
        priority_skills=["Solidity", "Rust", "Web3"],
    )
    assert "Blockchain Architect" not in tex
    assert "Solidity" not in tex
    assert "AI Engineer" in tex


def test_cv_style_layer_post_processing_and_compilation(tmp_path: Path):
    """Verify apply_cv_style_layer is a pure post-processor that preserves all agent conventions and compiles to PDF."""
    from app.schemas.user_profile import (
        UserProfile,
        PersonalInfo,
        ContactNumber,
        ResidenceAndMobility,
        Education,
        CareerPersona,
        SkillsAndTools,
        FeaturedProject,
    )
    from app.ai.formatters.latex_template import generate_base_latex_from_profile
    from app.ai.formatters.cv_style_layer import apply_cv_style_layer
    from app.ai.formatters.latex_engine import compile_latex

    profile = UserProfile(
        personal_info=PersonalInfo(
            full_name="Bahaa Kidwany",
            primary_email="bahaa@example.com",
            contact_numbers=[ContactNumber(country_code="EG", dial_code="+20", phone_number="1156222997", is_primary=True)],
            links={"linkedin": "https://linkedin.com/in/bahaa-kidwany", "github": "https://github.com/Bahaa-Kidwany"},
        ),
        residence_and_mobility=ResidenceAndMobility(current_residence={"city": "Cairo", "country": "Egypt"}),
        education=[Education(institution="EELU", degree="B.S.", field_of_study="CS", graduation_year=2023)],
        languages=[],
        career_personas=[
            CareerPersona(
                persona_id="ai_eng",
                target_title="AI Engineer",
                is_primary=True,
                seniority_level="Mid-Level",
                years_of_experience=3,
                summary_bio="Experienced in Python, PyTorch, and Agentic RAG systems.",
                skills_and_tools=SkillsAndTools(core_skills=["Python", "PyTorch"]),
                experience_highlights=[],
                featured_projects=[
                    FeaturedProject(
                        name="RAG Engine",
                        tech_stack=["Python", "Weaviate"],
                        summary="Built hybrid RAG pipeline.",
                        link="https://github.com/Bahaa-Kidwany",
                    )
                ],
                certifications=[],
            )
        ],
    )
    base_tex = generate_base_latex_from_profile(profile)
    assert apply_cv_style_layer(base_tex, "classic", "classic_cm") == base_tex

    styled_modern = apply_cv_style_layer(base_tex, "modern_left", "fira_sans")
    assert r"\usepackage[sfdefault]{FiraSans}" in styled_modern
    assert r"\begin{flushleft}" in styled_modern
    assert r"\nopagebreak" in styled_modern
    assert r"\begin{minipage}{\textwidth}" in styled_modern
    assert r"\text{\textbf{" not in styled_modern
    for icon in (r"\faPhone", r"\faEnvelope", r"\faLinkedin", r"\faGithub", r"\faLink"):
        assert icon in styled_modern

    for idx, (lay, fnt) in enumerate([("modern_left", "charter"), ("executive", "fira_sans")]):
        sub = tmp_path / f"case_{idx}"
        sub.mkdir()
        (sub / "cv.tex").write_text(apply_cv_style_layer(base_tex, lay, fnt), encoding="utf-8")
        status, _notes, errors = compile_latex(sub)
        assert status == "ok", f"Compilation failed for {lay}/{fnt}: {errors}"
        assert (sub / "cv.pdf").exists() and (sub / "cv.pdf").stat().st_size > 1000
