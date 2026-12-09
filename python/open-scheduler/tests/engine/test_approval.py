"""Approval stages in the engine (M8 spec §3.1, §3.2): the stages of a type, where a request is, and who a field
names."""

from open_scheduler.engine.approval import (
    IMPLICIT_STAGE,
    ApprovalStage,
    field_principals,
    named,
    next_stage,
    stage_at,
    stages_of,
)

LEAD = {"key": "lead", "label": "Team lead", "approvers": {"field": "manager"}}
HR = {"key": "hr", "label": "HR", "approvers": {"permission": "booking.approve"}}


def test_no_stages_is_the_implicit_one() -> None:
    assert stages_of([], "required") == (IMPLICIT_STAGE,)
    assert ApprovalStage("approval", None, "booking.approve", None) == IMPLICIT_STAGE


def test_stages_in_order() -> None:
    assert stages_of([LEAD, HR], "required") == (
        ApprovalStage("lead", "Team lead", None, "manager"),
        ApprovalStage("hr", "HR", "booking.approve", None),
    )


def test_stages_count_only_while_approval_is_required() -> None:
    assert stages_of([LEAD, HR], "none") == (IMPLICIT_STAGE,)


def test_where_a_request_is() -> None:
    stages = stages_of([LEAD, HR], "required")
    assert stage_at(stages, "hr") == (1, stages[1])
    assert stage_at(stages, "lead") == (0, stages[0])
    assert stage_at(stages, "gone") == (0, stages[0])  # a key no longer there is the first stage
    assert stage_at(stages, None) == (0, stages[0])
    assert next_stage(stages, "lead") == stages[1]
    assert next_stage(stages, "hr") is None
    assert next_stage(stages, "gone") == stages[1]  # it was at the first


def test_field_principals_leave_out_wrong_shapes_and_the_librarys_ids() -> None:
    values: list[object] = [
        [{"kind": "user", "id": "u1"}, {"kind": "group", "id": "g1"}],
        "junk",
        None,
        [{"kind": "user", "id": "open-scheduler:purged"}, {"kind": "user", "id": "plugin:x"}, {"id": "u9"}],
        [{"kind": "user", "id": "u2"}, {"kind": "group", "id": "g1"}],
    ]
    assert field_principals(values) == (frozenset({"u1", "u2"}), frozenset({"g1"}))
    assert field_principals([]) == (frozenset(), frozenset())


def test_named_by_id_or_by_a_group() -> None:
    users, groups = frozenset({"u1"}), frozenset({"g1"})
    assert named(users, groups, "u1", ())
    assert named(users, groups, "u2", ("g0", "g1"))
    assert not named(users, groups, "u2", ("g0",))
