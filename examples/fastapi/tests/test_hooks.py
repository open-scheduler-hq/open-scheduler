"""The demo's hooks answer `get_user` (M4 spec §12.4), so its calendar feeds read as their owners."""

from open_scheduler.hooks import UserLookup

from demo_host.hooks import TENANT_ID, USERS, DemoHooks


def test_the_demo_knows_its_four_users_in_its_tenant_and_nobody_elsewhere() -> None:
    hooks = DemoHooks()
    assert isinstance(hooks, UserLookup)
    for user_id in ("alice", "bob", "chris", "dana"):
        assert hooks.get_user(TENANT_ID, user_id) == USERS[user_id]
    assert hooks.get_user(TENANT_ID, "eve") is None
    assert hooks.get_user("another", "alice") is None
