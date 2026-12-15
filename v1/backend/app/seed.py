"""Idempotent seed script: roles, permissions, demo tenant (9 CNC + 32 VMC = 41 machines).

Clearly marks all seeded company data as is_demo=True (illustrative only).
"""

from __future__ import annotations

from datetime import date, time
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from .auth.rbac import ROLE_COMPANY_ADMIN, ROLE_PRODUCTION_USER, ROLE_SUPER_ADMIN
from .auth.security import hash_password
from .database import SessionLocal, set_rls_super_admin_bypass
from .models.masters import Machine, MachineRate, Shift, WorkCentre
from .models.tenancy import (
    Company,
    CompanySettings,
    Permission,
    Role,
    RolePermission,
    User,
)

PERMISSIONS: list[tuple[str, str]] = [
    ("view_profitability", "View Dashboard A/B, revenue, profit, and machine-cost margin"),
    ("view_prices", "View customer selling prices"),
    ("edit_masters", "Create/edit machines, rates, parts, routings, prices, shifts"),
    ("upload_production", "Upload shift production and downtime reports"),
    ("view_imports", "View import preview, validation errors, and history"),
    ("void_imports", "Void or correct committed import batches"),
    ("manage_users", "Create, edit role, and deactivate users"),
    ("view_audit", "View immutable audit trail"),
    ("export_reports", "Export CSV/XLSX costing reports"),
    ("manage_advisor", "Run detection, assign actions, and verify improvements"),
]

ROLE_MATRIX: dict[str, list[str]] = {
    ROLE_SUPER_ADMIN: [p[0] for p in PERMISSIONS],
    ROLE_COMPANY_ADMIN: [p[0] for p in PERMISSIONS],
    ROLE_PRODUCTION_USER: ["upload_production", "view_imports"],
}


def seed_database(db: Session) -> None:
    set_rls_super_admin_bypass(db, True)

    # 1. Permissions
    perm_map: dict[str, Permission] = {}
    for code, desc in PERMISSIONS:
        perm = db.scalar(select(Permission).where(Permission.code == code))
        if perm is None:
            perm = Permission(code=code, description=desc)
            db.add(perm)
            db.flush()
        perm_map[code] = perm

    # 2. Roles & RolePermissions
    role_map: dict[str, Role] = {}
    for code, perms in ROLE_MATRIX.items():
        role = db.scalar(select(Role).where(Role.code == code))
        if role is None:
            role = Role(code=code, name=code.replace("_", " ").title(), description="")
            db.add(role)
            db.flush()
        role_map[code] = role

        for pcode in perms:
            exists = db.scalar(
                select(RolePermission).where(
                    RolePermission.role_id == role.id,
                    RolePermission.permission_id == perm_map[pcode].id,
                )
            )
            if exists is None:
                db.add(RolePermission(role_id=role.id, permission_id=perm_map[pcode].id))

    # 3. Demo Company: Samarth Industries (41 machines: 9 CNC + 32 VMC)
    company = db.scalar(select(Company).where(Company.code == "SAMARTH_DEMO"))
    if company is None:
        company = Company(
            code="SAMARTH_DEMO",
            legal_name="Samarth Industries (Demo — Illustrative Data)",
            currency="INR",
            timezone="Asia/Kolkata",
            is_demo=True,
        )
        db.add(company)
        db.flush()
        db.add(CompanySettings(company_id=company.id))

    # 4. Work Centres
    wc_map: dict[str, WorkCentre] = {}
    for code, name in [("CNC", "Computer Numerical Control"), ("VMC", "Vertical Machining Centre")]:
        wc = db.scalar(
            select(WorkCentre).where(WorkCentre.company_id == company.id, WorkCentre.code == code)
        )
        if wc is None:
            wc = WorkCentre(company_id=company.id, code=code, name=name)
            db.add(wc)
            db.flush()
        wc_map[code] = wc

    # 5. Seed 9 CNC + 32 VMC = 41 machines with illustrative effective-dated rates
    effective_start = date(2026, 1, 1)
    for idx in range(1, 10):
        code = f"CNC-{idx:02d}"
        m = db.scalar(
            select(Machine).where(Machine.company_id == company.id, Machine.code == code)
        )
        if m is None:
            m = Machine(
                company_id=company.id,
                work_centre_id=wc_map["CNC"].id,
                code=code,
                name=f"CNC Lathe {idx:02d}",
                active_from=effective_start,
            )
            db.add(m)
            db.flush()
            db.add(
                MachineRate(
                    company_id=company.id,
                    machine_id=m.id,
                    hourly_rate=Decimal("600.000000"),
                    effective_from=effective_start,
                    includes_downtime_allowance=False,
                    rate_inclusions_note="Illustrative demo rate (pending confirmation)",
                )
            )

    for idx in range(1, 33):
        code = f"VMC-{idx:02d}"
        m = db.scalar(
            select(Machine).where(Machine.company_id == company.id, Machine.code == code)
        )
        if m is None:
            m = Machine(
                company_id=company.id,
                work_centre_id=wc_map["VMC"].id,
                code=code,
                name=f"VMC Centre {idx:02d}",
                active_from=effective_start,
            )
            db.add(m)
            db.flush()
            db.add(
                MachineRate(
                    company_id=company.id,
                    machine_id=m.id,
                    hourly_rate=Decimal("480.000000"),
                    effective_from=effective_start,
                    includes_downtime_allowance=False,
                    rate_inclusions_note="Illustrative demo rate (pending confirmation)",
                )
            )

    # 6. Default Shifts (A, B, C — overnight shift uses start date as production_date)
    shift_defs = [
        ("SHIFT-A", "Shift A (Morning)", time(6, 0), time(14, 0), 30, 480),
        ("SHIFT-B", "Shift B (Afternoon)", time(14, 0), time(22, 0), 30, 480),
        ("SHIFT-C", "Shift C (Night)", time(22, 0), time(6, 0), 30, 480),
    ]
    for code, name, st, et, brk, nom in shift_defs:
        sh = db.scalar(select(Shift).where(Shift.company_id == company.id, Shift.code == code))
        if sh is None:
            db.add(
                Shift(
                    company_id=company.id,
                    code=code,
                    name=name,
                    start_time=st,
                    end_time=et,
                    break_minutes=brk,
                    nominal_minutes=nom,
                )
            )

    # 7. Demo users (local dev passwords — MUST be changed in production)
    demo_users = [
        ("superadmin@costforge.local", "Platform Super Admin", None, ROLE_SUPER_ADMIN),
        ("admin@samarth.demo", "Plant Admin (Demo)", company.id, ROLE_COMPANY_ADMIN),
        ("shift@samarth.demo", "Shift In-charge (Demo)", company.id, ROLE_PRODUCTION_USER),
    ]
    for email, name, cid, role_code in demo_users:
        existing = db.scalar(select(User).where(User.email == email))
        if existing is None:
            db.add(
                User(
                    company_id=cid,
                    email=email,
                    name=name,
                    password_hash=hash_password("ChangeMe!123"),
                    role_id=role_map[role_code].id,
                    is_active=True,
                )
            )

    db.commit()


if __name__ == "__main__":
    with SessionLocal() as session:
        seed_database(session)
    print("Seed complete: Samarth Demo (9 CNC + 32 VMC = 41 machines), roles, shifts, users.")
