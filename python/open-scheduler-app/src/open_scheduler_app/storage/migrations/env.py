"""Alembic environment for the app's tables. Run through `prepare_database(..., extra=[APP_HISTORY])`."""

from alembic import context

from open_scheduler_app.storage.history import VERSION_TABLE, include_name, include_object
from open_scheduler_app.storage.models import Base

connection = context.config.attributes.get("connection")
if connection is None:
    raise RuntimeError("run the app's migrations through `open-scheduler app migrate`")

context.configure(
    connection=connection,
    target_metadata=Base.metadata,
    version_table=VERSION_TABLE,
    include_name=include_name,
    include_object=include_object,
    compare_type=True,
    render_as_batch=connection.dialect.name == "sqlite",
)
with context.begin_transaction():
    context.run_migrations()
