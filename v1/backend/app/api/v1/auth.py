"""Auth API routes: login, rotating refresh cookie, logout, current user."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ...audit.service import write_audit_log
from ...auth.rbac import AuthenticatedUser, get_current_user
from ...auth.security import (
    create_access_token,
    generate_refresh_token,
    hash_refresh_token,
    login_rate_limiter,
    verify_password,
)
from ...config import get_settings
from ...database import get_db
from ...models.tenancy import RefreshToken, User

router = APIRouter(prefix="/auth", tags=["auth"])

REFRESH_COOKIE_NAME = "costforge_refresh"


class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=255)


class UserProfileResponse(BaseModel):
    id: str
    company_id: str | None
    email: str
    name: str
    role: str
    permissions: list[str]


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in_seconds: int
    user: UserProfileResponse


def _set_refresh_cookie(response: Response, raw_token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path=f"{settings.api_v1_prefix}/auth",
        max_age=settings.refresh_token_expire_days * 86400,
    )


def _clear_refresh_cookie(response: Response) -> None:
    settings = get_settings()
    response.delete_cookie(
        key=REFRESH_COOKIE_NAME,
        path=f"{settings.api_v1_prefix}/auth",
    )


@router.post("/login", response_model=TokenResponse)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> TokenResponse:
    settings = get_settings()
    client_ip = request.client.host if request.client else "unknown"
    email_norm = payload.email.strip().lower()

    if not login_rate_limiter.allow(f"ip:{client_ip}", settings.login_rate_limit_per_ip):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many login attempts from this IP. Please try again later.",
        )
    if not login_rate_limiter.allow(
        f"ip_email:{client_ip}:{email_norm}", settings.login_rate_limit_per_ip_email
    ):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many login attempts for this account. Please try again later.",
        )

    user = db.scalar(select(User).where(User.email == email_norm))
    if (
        user is None
        or not user.is_active
        or user.deleted_at is not None
        or not verify_password(payload.password, user.password_hash)
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    now = datetime.now(timezone.utc)
    user.last_login_at = now

    raw_refresh, refresh_hash = generate_refresh_token()
    family_id = uuid.uuid4()
    db.add(
        RefreshToken(
            user_id=user.id,
            token_hash=refresh_hash,
            family_id=family_id,
            expires_at=now + timedelta(days=settings.refresh_token_expire_days),
        )
    )

    write_audit_log(
        db,
        company_id=user.company_id,
        actor=None,
        actor_email=user.email,
        actor_role=user.role.code,
        action="auth.login",
        entity_type="user",
        entity_id=str(user.id),
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()

    access_token = create_access_token(
        user_id=user.id,
        company_id=user.company_id,
        role_code=user.role.code,
    )
    _set_refresh_cookie(response, raw_refresh)

    return TokenResponse(
        access_token=access_token,
        expires_in_seconds=settings.access_token_expire_minutes * 60,
        user=UserProfileResponse(
            id=str(user.id),
            company_id=str(user.company_id) if user.company_id else None,
            email=user.email,
            name=user.name,
            role=user.role.code,
            permissions=sorted(p.code for p in user.role.permissions),
        ),
    )


@router.post("/refresh", response_model=TokenResponse)
def refresh_session(
    response: Response,
    costforge_refresh: str | None = Cookie(default=None),
    db: Session = Depends(get_db),
) -> TokenResponse:
    if not costforge_refresh:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing refresh token cookie",
        )

    settings = get_settings()
    now = datetime.now(timezone.utc)
    token_hash = hash_refresh_token(costforge_refresh)
    stored = db.scalar(select(RefreshToken).where(RefreshToken.token_hash == token_hash))
    if stored is None or stored.expires_at <= now:
        _clear_refresh_cookie(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
        )

    # Reuse / replay detection: revoke the entire token family immediately
    if stored.revoked_at is not None:
        db.execute(
            update(RefreshToken)
            .where(RefreshToken.family_id == stored.family_id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )
        db.commit()
        _clear_refresh_cookie(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token reuse detected; session revoked",
        )

    user = db.get(User, stored.user_id)
    if user is None or not user.is_active or user.deleted_at is not None:
        stored.revoked_at = now
        db.commit()
        _clear_refresh_cookie(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account is inactive",
        )

    new_raw, new_hash = generate_refresh_token()
    replacement = RefreshToken(
        user_id=user.id,
        token_hash=new_hash,
        family_id=stored.family_id,
        expires_at=now + timedelta(days=settings.refresh_token_expire_days),
    )
    db.add(replacement)
    db.flush()

    stored.revoked_at = now
    stored.replaced_by_id = replacement.id
    db.commit()

    access_token = create_access_token(
        user_id=user.id,
        company_id=user.company_id,
        role_code=user.role.code,
    )
    _set_refresh_cookie(response, new_raw)

    return TokenResponse(
        access_token=access_token,
        expires_in_seconds=settings.access_token_expire_minutes * 60,
        user=UserProfileResponse(
            id=str(user.id),
            company_id=str(user.company_id) if user.company_id else None,
            email=user.email,
            name=user.name,
            role=user.role.code,
            permissions=sorted(p.code for p in user.role.permissions),
        ),
    )


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    response: Response,
    costforge_refresh: str | None = Cookie(default=None),
    db: Session = Depends(get_db),
) -> None:
    if costforge_refresh:
        token_hash = hash_refresh_token(costforge_refresh)
        stored = db.scalar(select(RefreshToken).where(RefreshToken.token_hash == token_hash))
        if stored is not None and stored.revoked_at is None:
            stored.revoked_at = datetime.now(timezone.utc)
            db.commit()
    _clear_refresh_cookie(response)


@router.get("/me", response_model=UserProfileResponse)
def get_me(user: AuthenticatedUser = Depends(get_current_user)) -> UserProfileResponse:
    return UserProfileResponse(
        id=str(user.id),
        company_id=str(user.company_id) if user.company_id else None,
        email=user.email,
        name=user.name,
        role=user.role_code,
        permissions=sorted(user.permissions),
    )
