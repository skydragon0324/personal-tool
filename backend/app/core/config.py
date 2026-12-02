from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL


# backend/.env, wherever the server is started from. Real environment variables still win.
ENV_FILE = Path(__file__).resolve().parents[2] / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ENV_FILE, env_file_encoding="utf-8", extra="ignore")

    # The defaults are the database in docker-compose.yml.
    pg_host: str = "localhost"
    pg_port: int = 5432
    pg_user: str = "todo"
    pg_password: str = "todo"
    pg_database: str = "daily_todo"
    # With another schema than `public`, the app can share a database with other projects. Only
    # simple names, because it becomes part of a connection option.
    pg_schema: str = Field(default="public", pattern=r"^[a-z_][a-z0-9_]{0,62}$")
    # A whole address. When it is set, it is used instead of all the `PG_` settings.
    full_database_url: str = Field(default="", validation_alias="DATABASE_URL")
    test_database_url: str | None = None
    cors_origins: str = "http://localhost:3000"
    upload_dir: str = "uploads"
    max_upload_bytes: int = 10 * 1024 * 1024  # 10 MB
    public_base_url: str = "http://localhost:8000"
    environment: str = "development"
    session_cookie_name: str = "life_session"
    csrf_cookie_name: str = "life_csrf"
    csrf_header_name: str = "X-CSRF-Token"
    session_ttl_days: int = 30
    cookie_secure: bool | None = None

    @property
    def separate_schema(self) -> str | None:
        """The schema to use instead of the database's usual ones, if there is one."""
        if self.full_database_url.strip() or self.pg_schema == "public":
            return None
        return self.pg_schema

    @property
    def database_url(self) -> str:
        if self.full_database_url.strip():
            return self.full_database_url.strip()
        # Only this schema. With `public` as well, another project's tables there, including its
        # migration history, could be used by mistake.
        schema = self.separate_schema
        url = URL.create(
            "postgresql",
            username=self.pg_user,
            password=self.pg_password,
            host=self.pg_host,
            port=self.pg_port,
            database=self.pg_database,
            query={"options": f"-csearch_path={schema}"} if schema else {},
        )
        return url.render_as_string(hide_password=False)

    @property
    def public_base(self) -> str:
        """PUBLIC_BASE_URL without a trailing slash: the address browsers use to reach this API."""
        return self.public_base_url.strip().rstrip("/")

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def use_secure_cookies(self) -> bool:
        if self.cookie_secure is not None:
            return self.cookie_secure
        return self.environment.lower() == "production"

    @property
    def session_max_age_seconds(self) -> int:
        return self.session_ttl_days * 24 * 60 * 60


@lru_cache
def get_settings() -> Settings:
    return Settings()
