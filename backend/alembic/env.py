from logging.config import fileConfig
import os
import sys
from pathlib import Path

from alembic import context
from sqlalchemy import engine_from_config, pool, text

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import get_settings  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models import (  # noqa: E402, F401
    Board,
    BoardColumn,
    Category,
    InboxItem,
    Note,
    ScheduleEntry,
    Task,
    User,
    UserSession,
)

config = context.config


def _alembic_url() -> str:
    """Use an explicit override (pytest) so migrations never silently hit the app's database."""
    pinned = os.getenv("ALEMBIC_DATABASE_URL", "").strip()
    if pinned:
        return pinned
    return get_settings().database_url


config.set_main_option("sqlalchemy.url", _alembic_url().replace("%", "%%"))

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def _add_schema(connectable) -> None:
    """Create the schema in PG_SCHEMA. Only when it is missing, as that needs more permissions."""
    schema = get_settings().separate_schema
    if schema is None or os.getenv("ALEMBIC_DATABASE_URL", "").strip():
        return
    # Its own transaction, so Alembic still starts and commits its own.
    with connectable.begin() as connection:
        found = text("SELECT 1 FROM pg_namespace WHERE nspname = :name")
        if connection.scalar(found, {"name": schema}) is None:
            # The settings only allow simple names.
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    _add_schema(connectable)

    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)

        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
