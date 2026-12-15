"""Import API routes: templates, preview, transactional commit, void/correct & history.

Strictly redacts all financial/costing data from responses (especially production_user).
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ...audit.service import write_audit_log
from ...auth.rbac import (
    ROLE_COMPANY_ADMIN,
    ROLE_SUPER_ADMIN,
    AuthenticatedUser,
    get_current_user,
    require_roles,
)
from ...config import get_settings
from ...database import get_db
from ...imports.templates import generate_template_csv
from ...imports.validator import (
    FileValidationError,
    RowIssue,
    detect_and_validate_file,
    parse_csv_rows,
    validate_downtime_rows,
    validate_production_rows,
)
from ...models.imports import DowntimeEntry, ImportBatch, ImportRowError, ProductionEntry
from ...models.masters import Machine, Part, RoutingOperation, Shift
from ...models.tenancy import CompanySettings
from .pagination import PaginatedResponse, build_paginated

router = APIRouter(prefix="/imports", tags=["imports"])


def _require_tenant_id(user: AuthenticatedUser) -> uuid.UUID:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tenant company context required",
        )
    return user.effective_company_id


class RowIssueOut(BaseModel):
    row_number: int
    column_name: str | None
    severity: str
    code: str
    message: str


class ImportBatchSummaryOut(BaseModel):
    """Intentionally contains ZERO financial or costing fields."""

    id: str
    import_type: str
    file_name: str
    file_hash: str
    status: str
    total_rows: int
    valid_rows: int
    error_rows: int
    duplicate_rows: int
    commit_mode: str
    replaces_batch_id: str | None
    void_reason: str | None
    created_at: datetime
    committed_at: datetime | None
    voided_at: datetime | None
    issues: list[RowIssueOut] = Field(default_factory=list)


class VoidBatchRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


def _to_summary(batch: ImportBatch, issues: list[RowIssueOut] | None = None) -> ImportBatchSummaryOut:
    return ImportBatchSummaryOut(
        id=str(batch.id),
        import_type=batch.import_type,
        file_name=batch.file_name,
        file_hash=batch.file_hash,
        status=batch.status,
        total_rows=batch.total_rows,
        valid_rows=batch.valid_rows,
        error_rows=batch.error_rows,
        duplicate_rows=batch.duplicate_rows,
        commit_mode=batch.commit_mode,
        replaces_batch_id=str(batch.replaces_batch_id) if batch.replaces_batch_id else None,
        void_reason=batch.void_reason,
        created_at=batch.created_at,
        committed_at=batch.committed_at,
        voided_at=batch.voided_at,
        issues=issues or [],
    )


def _load_master_lookups(db: Session, company_id: uuid.UUID):
    shifts = list(
        db.scalars(
            select(Shift).where(Shift.company_id == company_id, Shift.deleted_at.is_(None))
        )
    )
    machines = list(
        db.scalars(
            select(Machine).where(Machine.company_id == company_id, Machine.deleted_at.is_(None))
        )
    )
    parts = list(
        db.scalars(select(Part).where(Part.company_id == company_id, Part.deleted_at.is_(None)))
    )
    routings = list(
        db.scalars(
            select(RoutingOperation).where(
                RoutingOperation.company_id == company_id, RoutingOperation.deleted_at.is_(None)
            )
        )
    )
    part_code_by_id = {p.id: p.code.upper() for p in parts}
    valid_part_setups = {
        (part_code_by_id[r.part_id], r.setup_code.upper()): r
        for r in routings
        if r.part_id in part_code_by_id
    }
    return (
        {s.code.upper(): s for s in shifts},
        {m.code.upper(): m for m in machines},
        {p.code.upper(): p for p in parts},
        valid_part_setups,
    )


def _read_and_validate_upload(raw: bytes, import_type: str) -> tuple[list[str], list[dict[str, str]]]:
    cfg = get_settings()
    if import_type not in ("production", "downtime"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="import_type must be 'production' or 'downtime'",
        )
    try:
        fmt = detect_and_validate_file(
            raw,
            max_bytes=cfg.max_import_bytes,
            max_xlsx_uncompressed=cfg.max_xlsx_uncompressed_bytes,
            max_xlsx_ratio=cfg.max_xlsx_compression_ratio,
            max_xlsx_entries=cfg.max_xlsx_entries,
        )
        if fmt != "csv":
            # Full openpyxl/xlrd adapter plugs in when running with installed spreadsheet libs
            raise FileValidationError(
                "PARSER_NOT_ENABLED",
                f"Detected valid {fmt.upper()} file; use CSV in minimal runtime or install openpyxl/xlrd",
            )
        return parse_csv_rows(raw, max_rows=cfg.max_import_rows)
    except FileValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{exc.code}: {exc.message}",
        ) from exc


def _store_issues(db: Session, company_id: uuid.UUID, batch_id: uuid.UUID, issues: list[RowIssue]) -> None:
    for issue in issues:
        db.add(
            ImportRowError(
                company_id=company_id,
                batch_id=batch_id,
                row_number=issue.row_number,
                column_name=issue.column_name,
                severity=issue.severity,
                code=issue.code,
                message=issue.message,
            )
        )


@router.get("/templates/{import_type}", response_class=PlainTextResponse)
def download_template(import_type: str) -> PlainTextResponse:
    if import_type not in ("production", "downtime"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="import_type must be 'production' or 'downtime'",
        )
    csv_text = generate_template_csv(import_type)
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{import_type}_template.csv"'},
    )


@router.post("/{import_type}/preview", response_model=ImportBatchSummaryOut)
async def preview_import(
    import_type: str,
    request: Request,
    file: UploadFile = File(...),
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ImportBatchSummaryOut:
    """Validate uploaded file without writing to production/downtime tables."""
    cid = _require_tenant_id(user)
    raw = await file.read()
    headers, raw_rows = _read_and_validate_upload(raw, import_type)
    shift_map, machine_map, part_map, setup_map = _load_master_lookups(db, cid)
    cset = db.get(CompanySettings, cid)

    if import_type == "production":
        existing_fps = set(
            db.scalars(
                select(ProductionEntry.row_fingerprint).where(
                    ProductionEntry.company_id == cid, ProductionEntry.voided_at.is_(None)
                )
            )
        )
        parsed, issues = validate_production_rows(
            company_id=str(cid),
            headers=headers,
            raw_rows=raw_rows,
            valid_shifts={k: v.nominal_minutes for k, v in shift_map.items()},
            valid_machines=set(machine_map.keys()),
            valid_parts=set(part_map.keys()),
            valid_part_setups=set(setup_map.keys()),
            existing_fingerprints=existing_fps,
            qty_reconciliation_mode=(cset.qty_reconciliation_mode if cset else "strict_error"),
        )
    else:
        existing_dt = list(
            db.scalars(
                select(DowntimeEntry).where(
                    DowntimeEntry.company_id == cid, DowntimeEntry.voided_at.is_(None)
                )
            )
        )
        shift_code_by_id = {v.id: k for k, v in shift_map.items()}
        machine_code_by_id = {v.id: k for k, v in machine_map.items()}
        existing_keys = {
            (
                d.production_date,
                shift_code_by_id[d.shift_id],
                machine_code_by_id[d.machine_id],
                d.category,
                d.reason_code,
            )
            for d in existing_dt
            if d.shift_id in shift_code_by_id and d.machine_id in machine_code_by_id
        }
        parsed, issues = validate_downtime_rows(
            headers=headers,
            raw_rows=raw_rows,
            valid_shifts={k: v.nominal_minutes for k, v in shift_map.items()},
            valid_machines=set(machine_map.keys()),
            existing_keys=existing_keys,
        )

    err_count = sum(1 for i in issues if i.severity == "error")
    dup_count = sum(1 for i in issues if i.severity == "duplicate")
    batch = ImportBatch(
        company_id=cid,
        import_type=import_type,
        file_name=(file.filename or f"{import_type}.csv")[:255],
        file_hash=hashlib.sha256(raw).hexdigest(),
        file_size_bytes=len(raw),
        status="previewed",
        total_rows=len(raw_rows),
        valid_rows=len(parsed),
        error_rows=err_count,
        duplicate_rows=dup_count,
        commit_mode=(cset.import_commit_mode if cset else "all_or_nothing"),
        uploaded_by=user.id,
    )
    db.add(batch)
    db.flush()
    _store_issues(db, cid, batch.id, issues)
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="import.preview",
        entity_type="import_batch",
        entity_id=str(batch.id),
        after={"import_type": import_type, "total_rows": batch.total_rows, "valid_rows": batch.valid_rows},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()

    return _to_summary(
        batch,
        [
            RowIssueOut(
                row_number=i.row_number,
                column_name=i.column_name,
                severity=i.severity,
                code=i.code,
                message=i.message,
            )
            for i in issues
        ],
    )


@router.post("/{import_type}/commit", response_model=ImportBatchSummaryOut)
async def commit_import(
    import_type: str,
    request: Request,
    file: UploadFile = File(...),
    replaces_batch_id: str | None = Form(default=None),
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ImportBatchSummaryOut:
    """Transactionally commit a validated import (optionally replacing/voiding an old batch)."""
    cid = _require_tenant_id(user)
    raw = await file.read()
    headers, raw_rows = _read_and_validate_upload(raw, import_type)
    shift_map, machine_map, part_map, setup_map = _load_master_lookups(db, cid)
    cset = db.get(CompanySettings, cid)
    commit_mode = cset.import_commit_mode if cset else "all_or_nothing"

    old_batch_uuid = uuid.UUID(replaces_batch_id) if replaces_batch_id else None
    now = datetime.now(timezone.utc)
    if old_batch_uuid is not None:
        if user.role_code not in (ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only admins can correct/replace a committed import batch",
            )
        old_batch = db.scalar(
            select(ImportBatch).where(
                ImportBatch.company_id == cid, ImportBatch.id == old_batch_uuid
            )
        )
        if old_batch is None or old_batch.status == "voided":
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch to replace not found")
        old_batch.status = "voided"
        old_batch.voided_at = now
        old_batch.voided_by = user.id
        old_batch.void_reason = "Replaced by correction import"
        if import_type == "production":
            for pe in db.scalars(
                select(ProductionEntry).where(
                    ProductionEntry.company_id == cid, ProductionEntry.import_batch_id == old_batch_uuid
                )
            ):
                pe.voided_at = now
        else:
            for de in db.scalars(
                select(DowntimeEntry).where(
                    DowntimeEntry.company_id == cid, DowntimeEntry.import_batch_id == old_batch_uuid
                )
            ):
                de.voided_at = now
        db.flush()

    if import_type == "production":
        existing_fps = set(
            db.scalars(
                select(ProductionEntry.row_fingerprint).where(
                    ProductionEntry.company_id == cid, ProductionEntry.voided_at.is_(None)
                )
            )
        )
        parsed_prod, issues = validate_production_rows(
            company_id=str(cid),
            headers=headers,
            raw_rows=raw_rows,
            valid_shifts={k: v.nominal_minutes for k, v in shift_map.items()},
            valid_machines=set(machine_map.keys()),
            valid_parts=set(part_map.keys()),
            valid_part_setups=set(setup_map.keys()),
            existing_fingerprints=existing_fps,
            qty_reconciliation_mode=(cset.qty_reconciliation_mode if cset else "strict_error"),
        )
        parsed_count = len(parsed_prod)
    else:
        existing_dt = list(
            db.scalars(
                select(DowntimeEntry).where(
                    DowntimeEntry.company_id == cid, DowntimeEntry.voided_at.is_(None)
                )
            )
        )
        shift_code_by_id = {v.id: k for k, v in shift_map.items()}
        machine_code_by_id = {v.id: k for k, v in machine_map.items()}
        existing_keys = {
            (
                d.production_date,
                shift_code_by_id[d.shift_id],
                machine_code_by_id[d.machine_id],
                d.category,
                d.reason_code,
            )
            for d in existing_dt
            if d.shift_id in shift_code_by_id and d.machine_id in machine_code_by_id
        }
        parsed_dt, issues = validate_downtime_rows(
            headers=headers,
            raw_rows=raw_rows,
            valid_shifts={k: v.nominal_minutes for k, v in shift_map.items()},
            valid_machines=set(machine_map.keys()),
            existing_keys=existing_keys,
        )
        parsed_count = len(parsed_dt)

    err_count = sum(1 for i in issues if i.severity == "error")
    dup_count = sum(1 for i in issues if i.severity == "duplicate")
    if commit_mode == "all_or_nothing" and (err_count > 0 or dup_count > 0):
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Import aborted (all_or_nothing): {err_count} errors, {dup_count} duplicates",
        )

    batch = ImportBatch(
        company_id=cid,
        import_type=import_type,
        file_name=(file.filename or f"{import_type}.csv")[:255],
        file_hash=hashlib.sha256(raw).hexdigest(),
        file_size_bytes=len(raw),
        status="committed",
        total_rows=len(raw_rows),
        valid_rows=parsed_count,
        error_rows=err_count,
        duplicate_rows=dup_count,
        commit_mode=commit_mode,
        replaces_batch_id=old_batch_uuid,
        uploaded_by=user.id,
        committed_at=now,
    )
    db.add(batch)
    db.flush()

    if import_type == "production":
        for row in parsed_prod:
            db.add(
                ProductionEntry(
                    company_id=cid,
                    import_batch_id=batch.id,
                    production_date=row.production_date,
                    shift_id=shift_map[row.shift_code].id,
                    machine_id=machine_map[row.machine_code].id,
                    part_id=part_map[row.part_code].id,
                    routing_operation_id=setup_map[(row.part_code, row.setup_code)].id,
                    run_start=row.run_start,
                    run_end=row.run_end,
                    elapsed_seconds=row.elapsed_seconds,
                    productive_seconds=row.productive_seconds,
                    productive_time_source=(
                        "verified_reported" if row.productive_seconds is not None else "missing"
                    ),
                    setup_changeover_seconds=row.setup_changeover_seconds,
                    total_produced_qty=row.total_produced_qty,
                    accepted_qty=row.accepted_qty,
                    rejected_qty=row.rejected_qty,
                    rework_qty=row.rework_qty,
                    rejection_reason=row.rejection_reason,
                    scrap_value=row.scrap_value,
                    tool_changes=row.tool_changes,
                    material_cost=row.material_cost,
                    operator_note=row.operator_note,
                    row_fingerprint=row.row_fingerprint,
                )
            )
    else:
        for row in parsed_dt:
            db.add(
                DowntimeEntry(
                    company_id=cid,
                    import_batch_id=batch.id,
                    production_date=row.production_date,
                    shift_id=shift_map[row.shift_code].id,
                    machine_id=machine_map[row.machine_code].id,
                    category=row.category,
                    duration_minutes=row.duration_minutes,
                    reason_code=row.reason_code,
                    reason_description=row.reason_description,
                )
            )

    _store_issues(db, cid, batch.id, issues)
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="import.commit",
        entity_type="import_batch",
        entity_id=str(batch.id),
        after={"import_type": import_type, "committed_rows": parsed_count},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return _to_summary(
        batch,
        [
            RowIssueOut(
                row_number=i.row_number,
                column_name=i.column_name,
                severity=i.severity,
                code=i.code,
                message=i.message,
            )
            for i in issues
        ],
    )


@router.post("/{batch_id}/void", response_model=ImportBatchSummaryOut)
def void_import_batch(
    batch_id: str,
    payload: VoidBatchRequest,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> ImportBatchSummaryOut:
    cid = _require_tenant_id(user)
    batch_uuid = uuid.UUID(batch_id)
    batch = db.scalar(
        select(ImportBatch).where(ImportBatch.company_id == cid, ImportBatch.id == batch_uuid)
    )
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Import batch not found")
    if batch.status == "voided":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Batch is already voided")

    now = datetime.now(timezone.utc)
    batch.status = "voided"
    batch.voided_at = now
    batch.voided_by = user.id
    batch.void_reason = payload.reason.strip()

    if batch.import_type == "production":
        for pe in db.scalars(
            select(ProductionEntry).where(
                ProductionEntry.company_id == cid, ProductionEntry.import_batch_id == batch_uuid
            )
        ):
            pe.voided_at = now
    else:
        for de in db.scalars(
            select(DowntimeEntry).where(
                DowntimeEntry.company_id == cid, DowntimeEntry.import_batch_id == batch_uuid
            )
        ):
            de.voided_at = now

    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="import.void",
        entity_type="import_batch",
        entity_id=batch_id,
        after={"reason": batch.void_reason},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return _to_summary(batch)


@router.get("/history", response_model=PaginatedResponse[ImportBatchSummaryOut])
def list_import_history(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=200),
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PaginatedResponse[ImportBatchSummaryOut]:
    cid = _require_tenant_id(user)
    total = int(
        db.scalar(select(func.count()).select_from(ImportBatch).where(ImportBatch.company_id == cid))
        or 0
    )
    rows = list(
        db.scalars(
            select(ImportBatch)
            .where(ImportBatch.company_id == cid)
            .order_by(ImportBatch.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    )
    return build_paginated([_to_summary(b) for b in rows], total, page, page_size)
