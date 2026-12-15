"""Application configuration via environment variables (no hardcoded secrets)."""

from __future__ import annotations

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "CostForge API"
    api_v1_prefix: str = "/api/v1"
    debug: bool = False

    # PostgreSQL 16 only (SQLite is forbidden)
    database_url: str = "postgresql+psycopg://costforge:change_me_local_only@localhost:5432/costforge"

    # Auth / JWT
    jwt_secret_key: str = "change_me_generate_a_long_random_secret"
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 7
    cookie_secure: bool = False

    # Login rate limiting
    login_rate_limit_per_ip_email: int = 5
    login_rate_limit_per_ip: int = 20

    # CORS
    cors_origins: str = "http://localhost:5173"

    # Import security limits
    max_import_bytes: int = 10 * 1024 * 1024
    max_import_rows: int = 10_000
    max_xlsx_uncompressed_bytes: int = 50 * 1024 * 1024
    max_xlsx_compression_ratio: int = 50
    max_xlsx_entries: int = 100

    # Advisor LLM (server-side only; per-tenant opt-in defaults to False)
    llm_provider: str = "mock"
    llm_api_key: str = ""
    llm_model: str = "gemini-2.5-flash"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
