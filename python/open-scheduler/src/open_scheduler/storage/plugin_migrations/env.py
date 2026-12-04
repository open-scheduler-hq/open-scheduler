"""Alembic environment for a plugin's own history (M4 spec §6): its version table is `osp_<plugin>_alembic_version`,
and it sees only the plugin's `osp_<plugin>_` tables. Run migrations through `open_scheduler.storage.migrate()`, or
`open-scheduler db upgrade`; the plugin's models must be imported to autogenerate a revision."""

from alembic import context

from open_scheduler.storage.base import Base  # importing the package registers the core's models
from open_scheduler.storage.migrate import plugin_filters, plugin_version_table

connection = context.config.attributes.get("connection")
plugin = context.config.attributes.get("plugin")
if connection is None or not isinstance(plugin, str):
    raise RuntimeError("run a plugin's migrations through open_scheduler.storage.migrate(engine, plugins=[...])")

include_name, include_object = plugin_filters(plugin)
context.configure(
    connection=connection,
    target_metadata=Base.metadata,
    version_table=plugin_version_table(plugin),
    include_name=include_name,
    include_object=include_object,
    compare_type=True,
    render_as_batch=connection.dialect.name == "sqlite",
)
with context.begin_transaction():
    context.run_migrations()
