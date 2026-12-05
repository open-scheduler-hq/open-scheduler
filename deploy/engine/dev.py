"""A key pair and tokens for running the engine in development and CI (M6 part B plan, decision 21). Never for
production: a deployment's tokens come from its identity provider or its own backend.

Run it from `python/`, whose environment has PyJWT:

    uv run python ../deploy/engine/dev.py key                         # deploy/engine/dev/{private,public}.pem
    uv run python ../deploy/engine/dev.py token alice scheduler-admins

`key` makes the pair once and keeps it (`deploy/engine/dev/` is git-ignored); `token` prints an RS256 token from it,
with the issuer `open-scheduler-dev` and the audience `open-scheduler` that `just engine` gives the engine.
"""

import argparse
import sys
import time
from pathlib import Path

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

ISSUER = "open-scheduler-dev"
AUDIENCE = "open-scheduler"
DEFAULT_DIR = Path(__file__).resolve().parent / "dev"


def key(directory: Path) -> Path:
    """Make the key pair in `directory` unless it's there; the public key's path."""
    private, public = directory / "private.pem", directory / "public.pem"
    if private.exists() and public.exists():
        return public
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    made = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private.touch(mode=0o600)
    private.write_bytes(
        made.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    )
    public.write_bytes(
        made.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    )
    return public


def token(directory: Path, user: str, groups: list[str], minutes: int) -> str:
    """A token for `user` in `groups`, valid for `minutes`, signed with the pair in `directory`."""
    private = serialization.load_pem_private_key((directory / "private.pem").read_bytes(), password=None)
    now = int(time.time())
    claims = {
        "iss": ISSUER,
        "aud": AUDIENCE,
        "sub": user,
        "name": user.title(),
        "groups": groups,
        "iat": now,
        "exp": now + minutes * 60,
    }
    return jwt.encode(claims, private, algorithm="RS256")  # pyright: ignore[reportArgumentType]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="dev.py", description=__doc__.split("\n\n")[0] if __doc__ else None)
    parser.add_argument("--dir", type=Path, default=DEFAULT_DIR, help=f"where the pair is (default: {DEFAULT_DIR})")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("key", help="make the key pair unless it's there, and print the public key's path")
    made = commands.add_parser("token", help="print a token for USER in GROUPs")
    made.add_argument("user", metavar="USER")
    made.add_argument("groups", metavar="GROUP", nargs="*")
    made.add_argument("--minutes", type=int, default=60, help="how long it's valid (default: 60)")
    # --dir is accepted after the command too, as smoke.sh writes it.
    for command in commands.choices.values():
        command.add_argument("--dir", type=Path, default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if args.command == "key":
        print(key(args.dir))
        return 0
    if not (args.dir / "private.pem").exists():
        print(f"error: no key pair in {args.dir}: run `dev.py key` first", file=sys.stderr)
        return 1
    print(token(args.dir, args.user, args.groups, args.minutes))
    return 0


if __name__ == "__main__":
    sys.exit(main())
