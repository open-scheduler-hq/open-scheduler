"""`open_scheduler.identity` without the `jwt` extra (M6 spec §3.8): the settings import, as Django and Flask hosts use
them; what checks tokens raises an `ImportError` that names the extra. Run in a subprocess, with PyJWT made
unimportable."""

import subprocess
import sys
import textwrap

import pytest

WITHOUT_JWT = """
    import sys

    class NoJwt:
        def find_spec(self, name, path=None, target=None):
            if name == "jwt" or name.startswith("jwt."):
                raise ImportError(f"No module named {name!r} (hidden by the test)")
            return None

    sys.meta_path.insert(0, NoJwt())
"""


def run(code: str) -> subprocess.CompletedProcess[str]:
    script = textwrap.dedent(WITHOUT_JWT) + textwrap.dedent(code)
    return subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=False)


def test_the_settings_import_without_pyjwt() -> None:
    done = run("""
        from open_scheduler.identity import JwtSettings, RoleMap
        JwtSettings(issuer="https://login.example.com", audience=("app",))
        RoleMap({"admins": "owner"})  # any host's authorize may use it (M6 spec §2.4)
        import open_scheduler.api, open_scheduler.service
        assert "jwt" not in sys.modules
        print("ok")
    """)
    assert done.stdout.strip() == "ok", done.stderr


@pytest.mark.parametrize("name", ["JwksKeys", "TokenChecker", "JwtHooks"])
def test_what_checks_tokens_names_the_extra_without_pyjwt(name: str) -> None:
    done = run(f"""
        try:
            from open_scheduler.identity import {name}
        except ImportError as error:
            print(error)
    """)
    assert "pip install 'open-scheduler[jwt]'" in done.stdout, done.stderr


def test_the_core_never_imports_the_identity_package() -> None:
    done = subprocess.run(
        [sys.executable, "-c", "import open_scheduler.api, open_scheduler.service, sys; print(sorted(m for m in "
         "sys.modules if m.startswith('open_scheduler.identity') or m == 'jwt'))"],
        capture_output=True, text=True, timeout=60, check=False,
    )  # fmt: skip
    assert done.stdout.strip() == "[]", done.stderr
