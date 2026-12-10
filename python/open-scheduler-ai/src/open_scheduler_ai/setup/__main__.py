"""`python -m open_scheduler_ai.setup --write`: writes `guide.md` and `example.json` (run by `just gen-client`)."""

import sys

from .guide import write

if sys.argv[1:] != ["--write"]:
    sys.exit("usage: python -m open_scheduler_ai.setup --write")
write()
