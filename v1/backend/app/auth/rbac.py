"""Server-side RBAC, tenant scoping, per-request is_active check, and redaction."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass

from fastapi import Depends, Header, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt
from sqlalchemy.orm import Session

from ..database import get_db, set_rls_super_admin_bypass, set_rls_tenant
from ..models.tenancy import User
from .security import decode_access_token

ROLE_SUPER_ADMIN = "owner_super_admin"
ROLE_COMPANY_ADMIN = "company_admin"
ROLE_PRODUCTION_USER = "production_user"

FORBIDDEN_FINANCIAL_KEYS: frozenset[str] = frozenset(
    {
        "hourly_rate",
        "hourly_rate_used",
        "selling_price",
        "selling_price_excl_gst",
        "revenue",
        "profit",
        "profit_loss",
        "profit_loss_direct",
        "profit_loss_with_downtime",
        "margin",
        "margin_pct",
        "machine_cost_margin_pct",
        "machine_cost_margin_pct_direct",
        "machine_cost_margin_pct_with_downtime",
        "batch_direct_cost",
        "batch_total_cost",
        "allocated_breakdown_cost",
        "allocated_blockage_cost",
        "allocated_other_cost",
        "allocated_downtime_total",
        "standard_cost_per_piece",
        "actual_direct_cost_per_piece",
        "saleable_cost_per_piece",
        "estimated_opportunity_note",
        "scrap_value",
        "material_cost",
        "rework_pool_cost",
        "unallocated_cost",
        "manufacturing_cost",
    }
)

_bearer = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthenticatedUser:
    id: uuid.UUID
    company_id: uuid.UUID | None
    email: str
    name: str
    role_code: str
    permissions: frozenset[str]
    effective_company_id: uuid.UUID | None


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    x_company_id: str | None = Header(default=None, alias="X-Company-Id"),
    db: Session = Depends(get_db),
) -> AuthenticatedUser:
    """Validate JWT, enforce per-request is_active check, and bind PostgreSQL RLS."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )
    try:
        payload = decode_access_token(credentials.credentials)
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired access token",
        ) from exc

    user_id_raw = payload.get("sub")
    if not isinstance(user_id_raw, str):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject")

    try:
        user_id = uuid.UUID(user_id_raw)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid user ID"
        ) from exc

    # Per-request is_active & soft-delete check against PostgreSQL
    user = db.get(User, user_id)
    if user is None or not user.is_active or user.deleted_at is not None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account is inactive or no longer exists",
        )

    role_code = user.role.code
    permissions = frozenset(p.code for p in user.role.permissions)

    effective_company_id = user.company_id
    if role_code == ROLE_SUPER_ADMIN:
        if x_company_id:
            try:
                effective_company_id = uuid.UUID(x_company_id)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Invalid X-Company-Id header",
                ) from exc
            set_rls_super_admin_bypass(db, False)
            set_rls_tenant(db, effective_company_id)
        else:
            set_rls_super_admin_bypass(db, True)
            set_rls_tenant(db, None)
    else:
        if user.company_id is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Tenant-scoped user has no assigned company",
            )
        set_rls_super_admin_bypass(db, False)
        set_rls_tenant(db, user.company_id)

    return AuthenticatedUser(
        id=user.id,
        company_id=user.company_id,
        email=user.email,
        name=user.name,
        role_code=role_code,
        permissions=permissions,
        effective_company_id=effective_company_id,
    )


def require_roles(*allowed_roles: str) -> Callable[..., AuthenticatedUser]:
    def _dependency(user: AuthenticatedUser = Depends(get_current_user)) -> AuthenticatedUser:
        if user.role_code not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient role permissions for this resource",
            )
        return user

    return _dependency


def require_permission(permission_code: str) -> Callable[..., AuthenticatedUser]:
    def _dependency(user: AuthenticatedUser = Depends(get_current_user)) -> AuthenticatedUser:
        if user.role_code != ROLE_SUPER_ADMIN and permission_code not in user.permissions:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required permission: {permission_code}",
            )
        return user

    return _dependency


def find_forbidden_financial_keys(payload: object, path: str = "$") -> list[str]:
    """Recursively inspect a JSON-like payload for leaked financial keys."""
    leaks: list[str] = []
    if isinstance(payload, dict):
        for key, value in payload.items():
            current = f"{path}.{key}"
            if str(key) in FORBIDDEN_FINANCIAL_KEYS:
                leaks.append(current)
            leaks.extend(find_forbidden_financial_keys(value, current))
    elif isinstance(payload, list):
        for idx, item in enumerate(payload):
            leaks.extend(find_forbidden_financial_keys(item, f"{path}[{idx}]"))
    return leaks


def redact_for_production_user(payload: dict[str, object]) -> dict[str, object]:
    """Strip financial keys from shared dictionaries when returning to production_user."""
    cleaned: dict[str, object] = {}
    for key, value in payload.items():
        if key in FORBIDDEN_FINANCIAL_KEYS:
            continue
        if isinstance(value, dict):
            cleaned[key] = redact_for_production_user(value)
        elif isinstance(value, list):
            cleaned[key] = [
                redact_for_production_user(v) if isinstance(v, dict) else v for v in value
            ]
        else:
            cleaned[key] = value
    return cleaned
