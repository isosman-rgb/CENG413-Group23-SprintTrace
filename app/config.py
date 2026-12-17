import os
import secrets


class Settings:
    """All runtime configuration loaded strictly from environment variables."""

    DATABASE_URL: str = os.environ.get("DATABASE_URL", "sqlite:///./sprinttrace_local.db")
    JWT_SECRET: str = os.environ.get("JWT_SECRET") or secrets.token_hex(32)
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRE_HOURS: int = int(os.environ.get("JWT_EXPIRE_HOURS", "24"))
    MAX_EVIDENCE_BYTES: int = int(os.environ.get("MAX_EVIDENCE_BYTES", str(2 * 1024 * 1024)))
    ALLOWED_EVIDENCE_MIMES: tuple[str, ...] = (
        "image/png",
        "image/jpeg",
        "application/pdf",
    )
    # Optional Bonus 3 AI settings (never hardcoded)
    AI_API_KEY: str = os.environ.get("AI_API_KEY", "")
    AI_BASE_URL: str = os.environ.get("AI_BASE_URL", "https://api.openai.com/v1")
    AI_MODEL: str = os.environ.get("AI_MODEL", "gpt-4o-mini")


settings = Settings()
