"""The `open-scheduler` command (`cli`), from its first moment: what a command needs takes up to a second to load, so
nothing heavy is imported before Ctrl+C ends that."""

from .stopping import ctrl_c_ends


def run() -> None:
    ctrl_c_ends()
    from . import cli

    cli.run()


if __name__ == "__main__":
    run()
