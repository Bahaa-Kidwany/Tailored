import subprocess
import sys
import types
from pathlib import Path

if "boto3" not in sys.modules:
    _boto3 = types.ModuleType("boto3")
    _boto3.client = lambda *a, **kw: types.SimpleNamespace(put_object=lambda **k: None)
    sys.modules["boto3"] = _boto3
    _botocore = types.ModuleType("botocore")
    _botocore.__path__ = []
    _botocore_client = types.ModuleType("botocore.client")
    _botocore_client.Config = lambda **kw: kw
    sys.modules["botocore"] = _botocore
    sys.modules["botocore.client"] = _botocore_client

LATEX_ROOT = Path(__file__).resolve().parents[1]
if str(LATEX_ROOT) not in sys.path:
    sys.path.insert(0, str(LATEX_ROOT))

import pytest  # noqa: E402
import app.latex_engine as latex_engine  # noqa: E402
import app.worker as latex_worker  # noqa: E402


@pytest.mark.parametrize(
    "bad_tex",
    [
        r"\immediate\write18{id}",
        r"\input{/etc/passwd}",
        r"\input{/proc/self/environ}",
        r"\include{secrets}",
        r"\openin1=/etc/passwd",
        r"\catcode`\@=11",
        r"\verbatiminput{/etc/hosts}",
        r"\lstinputlisting{/etc/passwd}",
    ],
)
def test_validate_latex_safety_blocks_dangerous_primitives(bad_tex):
    with pytest.raises(ValueError):
        latex_engine.validate_latex_safety(bad_tex)


def test_validate_latex_safety_allows_glyphtounicode():
    latex_engine.validate_latex_safety(r"\input{glyphtounicode}" "\n" r"\begin{document}Hello\end{document}")


def test_compile_latex_passes_no_shell_escape_and_timeout(tmp_path, monkeypatch):
    tex = tmp_path / "cv.tex"
    tex.write_text(r"\documentclass{article}\begin{document}Hi\end{document}", encoding="utf-8")

    monkeypatch.setattr(latex_engine, "find_latex_compiler", lambda: ("pdflatex", "/usr/bin/pdflatex"))
    recorded = {}

    def fake_run(cmd, **kwargs):
        recorded["cmd"] = cmd
        recorded["timeout"] = kwargs.get("timeout")
        raise subprocess.TimeoutExpired(cmd=cmd, timeout=30)

    monkeypatch.setattr(subprocess, "run", fake_run)
    status, _notes, errors = latex_engine.compile_latex(tmp_path)
    assert status == "failed"
    assert "-no-shell-escape" in recorded["cmd"]
    assert recorded["timeout"] == 30
    assert any("timed out" in e.lower() for e in errors)


def test_fail_compile_test_hook_ignored_in_production(monkeypatch):
    monkeypatch.setattr(latex_worker.settings, "environment", "production")
    monkeypatch.setattr(latex_worker, "compile_latex", lambda folder: ("failed", [], ["real compiler"]))
    ok, _tex, _pdf, err = latex_worker._compile_and_upload(
        user_id="u1",
        doc_id="d1",
        version_no=1,
        latex_content=r"\documentclass{article}\begin{document}\FAIL_COMPILE_TEST\end{document}",
    )
    assert ok is False
    assert "Simulated LaTeX compile failure" not in err
