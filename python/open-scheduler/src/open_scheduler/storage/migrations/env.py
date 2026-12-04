"""Alembic environment for open-scheduler. Run migrations through `open_scheduler.storage.migrate()`."""

from alembic import context

from open_scheduler.storage.base import Base  # importing the package registers every model
from open_scheduler.storage.migrate import VERSION_TABLE, include_name, include_object

connection = context.config.attributes.get("connection")
if connection is None:
    raise RuntimeError("run open-scheduler migrations through open_scheduler.storage.migrate(engine)")

context.configure(
    connection=connection,
    target_metadata=Base.metadata,
    version_table=VERSION_TABLE,
    include_name=include_name,
    include_object=include_object,  # plugins' models are on the same Base
    compare_type=True,
    render_as_batch=connection.dialect.name == "sqlite",
)
with context.begin_transaction():
    context.run_migrations()
