"""The `open-scheduler` command (`cli`), from its first moment: the command line takes up to a second to load, so
nothing heavy is imported before it takes Ctrl+C."""

from .stopping import ctrl_c_ends


def run() -> None:
    ctrl_c_ends()
    from . import cli

    cli.run()


if __name__ == "__main__":
    run()
