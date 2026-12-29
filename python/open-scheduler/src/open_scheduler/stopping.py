"""How SIGTERM and SIGINT stop the commands that run until stopped (`open-scheduler serve` and `worker`, and the app's):
as an interrupt that their loops catch, so a service manager's stop is graceful."""

import atexit
import contextlib
import os
import signal
import sys
import threading
import time
from collections.abc import Callable, Generator
from types import FrameType
from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from sys import UnraisableHookArgs

__all__ = [
    "Stopped",
    "ctrl_c_ends",
    "ctrl_c_interrupts",
    "interrupted",
    "stops_begin",
    "stops_end",
    "stops_ignored",
    "stops_raise",
]

_AGAIN_S: Final = 0.01
_LOCK_NOT_HELD: Final = {"release unlocked lock", "cannot release un-acquired lock"}  # a Lock's words, and an RLock's
_stopped = False  # whether a stop was raised since `stops_begin`


class Stopped(KeyboardInterrupt):
    """A stop signal. A class of its own, since Python up to 3.13 remembers a plain KeyboardInterrupt that went through
    `exec` of a text, as in SQLAlchemy's generated code, and ends as if killed by SIGINT though it was caught."""

    def __init__(self, signum: int) -> None:
        super().__init__()
        self.signum = signum


def interrupted(error: BaseException) -> bool:
    """Whether `error` is a KeyboardInterrupt, or the RuntimeError that hides one. Python's own `threading` is Python
    code: raised just before a thread that waited takes its lock back, an interrupt makes it give back a lock it
    doesn't have, and that error comes out instead."""
    if isinstance(error, RuntimeError) and error.__context__ is not None and str(error) in _LOCK_NOT_HELD:
        return interrupted(error.__context__)
    return isinstance(error, KeyboardInterrupt)


def _alarm(every: float) -> None:
    """SIGALRM every so many seconds, or no more with 0. Windows has none: a dropped stop waits for the block's end."""
    if sys.platform != "win32":
        signal.setitimer(signal.ITIMER_REAL, every, every)


def _not_begun(*_: object) -> None:
    _ignored()  # a second one right behind would say it twice
    os.write(2, b"error: stopped\n")
    os._exit(130)


def ctrl_c_ends() -> None:
    """Ctrl+C ends the process at once, with a line, while the command line loads: it's a traceback else, and lost where
    the code that is loaded goes on after any error, as pydantic does. Nothing has begun yet that it could break off."""
    if signal.getsignal(signal.SIGINT) is signal.default_int_handler:
        signal.signal(signal.SIGINT, _not_begun)


def ctrl_c_interrupts() -> None:
    """After `ctrl_c_ends`: Ctrl+C is a KeyboardInterrupt again, for a command with something to tidy up."""
    if signal.getsignal(signal.SIGINT) is _not_begun:
        signal.signal(signal.SIGINT, signal.default_int_handler)


@contextlib.contextmanager
def stops_raise(*, once: bool = False) -> Generator[None]:
    """SIGTERM and SIGINT raise `Stopped` meanwhile; SIGINT too, since a process started with it ignored (a shell's
    background job) would otherwise not stop on it. It may come at any point, also while the handlers change, so catch
    it around the `with`. Outside the main thread, where handlers can't be set, it changes nothing.

    Python drops an exception raised in a finalizer or in a weak reference's callback, and a garbage collection runs
    those anywhere. A stop dropped there is sent again a moment later, or the command would run on. By a timer rather
    than a thread, which can't be started safely in the middle of a collection. A stop that Python's lock code hides
    behind an error of its own (see `interrupted`) comes out as itself.

    `once` is for a command that ends once the block was stopped: a wrapper's stop can follow Ctrl+C within a
    millisecond, and would cut off the rollback or the line that says so. So only the first one raises, and from there
    on both signals do nothing, after the block too."""
    global _stopped
    if threading.current_thread() is not threading.main_thread():
        yield
        return
    owed: int | None = None  # the stop to send again
    ticked = False  # whether the timer ran
    came: int | None = None  # the last stop raised
    over = False  # whether the block has ended
    report = sys.unraisablehook

    def later(signum: int) -> None:
        nonlocal owed, ticked, came
        owed, ticked, came = signum, True, None
        _alarm(_AGAIN_S)

    def dropped(unraisable: "UnraisableHookArgs") -> None:
        if isinstance(unraisable.exc_value, Stopped):
            later(unraisable.exc_value.signum)
        else:
            report(unraisable)

    def in_dropped(frame: FrameType | None) -> bool:
        """Whether a signal interrupted `dropped`, where an exception is lost for good."""
        while frame is not None and frame.f_code is not dropped.__code__:
            frame = frame.f_back
        return frame is not None

    def stop(signum: int, frame: FrameType | None) -> None:
        nonlocal came
        if once and (over or came is not None):
            return
        if in_dropped(frame):
            later(signum)
        else:
            came = signum
            raise Stopped(signum)

    def again(signum: int, frame: FrameType | None) -> None:
        nonlocal owed
        if in_dropped(frame):
            return  # the next one will do
        sent, owed = owed, None
        _alarm(0)
        if sent is not None:
            signal.raise_signal(sent)  # to `stop`, or to uvicorn's handler once it has set its own

    handlers: dict[int, Callable[[int, FrameType | None], None]] = {signal.SIGTERM: stop, signal.SIGINT: stop}
    if sys.platform != "win32":
        handlers = {signal.SIGALRM: again, **handlers}  # set first and given back last
    previous = {signum: signal.getsignal(signum) for signum in handlers}
    try:
        sys.unraisablehook = dropped
        for signum, handler in handlers.items():
            signal.signal(signum, handler)
        yield
        if owed is not None:
            came = owed
            raise Stopped(owed)
    except RuntimeError as error:
        if came is None or not interrupted(error):
            raise
        raise Stopped(came) from error
    finally:
        over = True
        _stopped = _stopped or came is not None
        owed = None  # a tick from here on has nothing to send
        sys.unraisablehook = report
        _alarm(0)
        if ticked:  # macOS can deliver one last tick just after that, which mustn't meet SIGALRM's default action
            with contextlib.suppress(Stopped):  # a second stop is one with the first
                time.sleep(0.002)
        if once and came is not None:
            previous |= {signal.SIGTERM: signal.SIG_IGN, signal.SIGINT: signal.SIG_IGN}
        for signum, before in reversed(previous.items()):
            signal.signal(signum, before if before is not None else signal.SIG_DFL)


def _ignored(*_: object) -> None:
    if threading.current_thread() is threading.main_thread():
        for signum in (signal.SIGTERM, signal.SIGINT):
            signal.signal(signum, signal.SIG_IGN)


def stops_begin() -> None:
    """For a command that `stops_end` ends: a stop taken in this process before has nothing to do with it."""
    global _stopped
    _stopped = False


def stops_end(code: int, says: str | None = None) -> None:
    """For a command whose exit code is settled, with the last line it says: SIGTERM and SIGINT no longer change either.
    One that comes while Python itself ends (a second Ctrl+C, or a wrapper's stop beside the terminal's) would replace
    the code with 143, or with 130 and a traceback.

    Python waits for its threads first, though, and one may wait for good, as a request's does for a database that no
    longer answers. A command that was stopped has given them their time, so the process ends here, without them; else
    a stop ends that wait."""
    _ignored()
    if says is not None:
        print(says, file=sys.stderr)
    if threading.current_thread() is not threading.main_thread():
        return

    def leave(*_: object) -> None:
        # Not a public call, though Python 3.15's multiprocessing uses it. Without it the process still ends.
        run_exitfuncs = getattr(atexit, "_run_exitfuncs", None)
        if run_exitfuncs is not None:
            run_exitfuncs()
        for stream in (sys.stdout, sys.stderr):
            with contextlib.suppress(Exception):  # closed, or in the middle of a line
                stream.flush()
        os._exit(code)

    if _stopped:
        leave()
    atexit.register(_ignored)  # what is registered last runs first, right after the threads have ended
    for signum in (signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, leave)


@contextlib.contextmanager
def stops_ignored() -> Generator[None]:
    """SIGTERM and SIGINT do nothing meanwhile: for the short cleaning up of a command that ends anyway, which a second
    stop would only cut off. Outside the main thread it changes nothing."""
    if threading.current_thread() is not threading.main_thread():
        yield
        return
    previous = {signum: signal.getsignal(signum) for signum in (signal.SIGTERM, signal.SIGINT)}
    _ignored()
    try:
        yield
    finally:
        for signum, before in previous.items():
            signal.signal(signum, before if before is not None else signal.SIG_DFL)
