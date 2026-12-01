from __future__ import annotations

import uuid

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from app.core.config import ENV_FILE, Settings

NAMES = ["HOST", "PORT", "USER", "PASSWORD", "DATABASE", "SCHEMA"]


@pytest.fixture(autouse=True)
def no_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    """Without this computer's own settings."""
    monkeypatch.delenv("DATABASE_URL", raising=False)
    for name in NAMES:
        monkeypatch.delenv(f"PG_{name}", raising=False)


def _settings(monkeypatch: pytest.MonkeyPatch, **values: str) -> Settings:
    for name, value in values.items():
        monkeypatch.setenv(name, value)
    return Settings(_env_file=None)


def test_the_address_is_made_from_the_separate_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    password = "p@ss/w:rd#%40 ?"
    settings = _settings(
        monkeypatch,
        PG_HOST="db.example.com",
        PG_PORT="5433",
        PG_USER="us@er",
        PG_PASSWORD=password,
        PG_DATABASE="tasks",
    )
    url = make_url(settings.database_url)
    assert (url.host, url.port, url.database) == ("db.example.com", 5433, "tasks")
    # Special characters need no encoding in the settings.
    assert (url.username, url.password) == ("us@er", password)
    assert dict(url.query) == {}


def test_another_schema_is_the_only_one_used(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = _settings(monkeypatch, PG_SCHEMA="personal_tool_v2")
    assert make_url(settings.database_url).query == {"options": "-csearch_path=personal_tool_v2"}
    assert settings.separate_schema == "personal_tool_v2"


@pytest.mark.parametrize("schema", ["Upper", "two words", "a,b", "a -cfsync=off", "1st", "", 'a"b'])
def test_schema_names_are_checked(monkeypatch: pytest.MonkeyPatch, schema: str) -> None:
    with pytest.raises(ValidationError):
        _settings(monkeypatch, PG_SCHEMA=schema)


def test_database_url_is_used_instead_when_it_is_set(monkeypatch: pytest.MonkeyPatch) -> None:
    url = "postgresql://todo:todo@localhost:5432/other"
    settings = _settings(monkeypatch, DATABASE_URL=url, PG_HOST="db", PG_SCHEMA="other_schema")
    assert settings.database_url == url
    assert settings.separate_schema is None
    # Left empty, it counts as not set.
    settings = _settings(monkeypatch, DATABASE_URL=" ")
    assert make_url(settings.database_url).host == "db"


def test_the_example_file_has_no_real_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = Settings(_env_file=ENV_FILE.with_name(".env.example"))
    url = make_url(settings.database_url)
    assert (url.host, url.password) == ("localhost", "CHANGE_ME")
    assert settings.separate_schema is None


def test_a_separate_schema_does_not_see_other_tables(
    monkeypatch: pytest.MonkeyPatch, test_engine
) -> None:
    schema = f"test_{uuid.uuid4().hex}"
    test_url = test_engine.url
    settings = _settings(
        monkeypatch,
        PG_HOST=test_url.host,
        PG_PORT=str(test_url.port or 5432),
        PG_USER=test_url.username,
        PG_PASSWORD=test_url.password or "",
        PG_DATABASE=test_url.database,
        PG_SCHEMA=schema,
    )
    engine = create_engine(settings.database_url)
    try:
        with test_engine.begin() as connection:
            connection.execute(text(f"CREATE SCHEMA {schema}"))
        with engine.begin() as connection:
            assert connection.scalar(text("SELECT current_schema()")) == schema
            # The test database's own migration history is in `public`.
            assert connection.scalar(text("SELECT to_regclass('alembic_version')")) is None
            connection.execute(text("CREATE TABLE only_here (id int)"))
        with test_engine.connect() as connection:
            assert connection.scalar(text("SELECT to_regclass('only_here')")) is None
    finally:
        engine.dispose()
        with test_engine.begin() as connection:
            connection.execute(text(f"DROP SCHEMA IF EXISTS {schema} CASCADE"))
