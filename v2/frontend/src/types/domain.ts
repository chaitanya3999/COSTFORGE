export type RoleCode = "owner_super_admin" | "company_admin" | "production_user";

export type DataQuality = "actual" | "estimated" | "incomplete";

export interface UserProfile {
  id: string;
  company_id: string | null;
  email: string;
  name: string;
  role: RoleCode;
  permissions: string[];
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in_seconds: number;
  user: UserProfile;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface WorkCentre {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
}

export interface Machine {
  id: string;
  work_centre_id: string;
  code: string;
  name: string;
  status: "active" | "inactive" | "maintenance";
  active_from: string;
  active_to: string | null;
  is_active: boolean;
}

export interface MachineRate {
  id: string;
  machine_id: string;
  hourly_rate: string;
  effective_from: string;
  effective_to: string | null;
  includes_downtime_allowance: boolean;
  rate_inclusions_note: string;
}

export interface Customer {
  id: string;
  code: string;
  name: string;
  contact_email: string | null;
  is_active: boolean;
}

export interface CustomerPrice {
  id: string;
  customer_id: string;
  part_id: string;
  selling_price: string;
  unit_of_measure: string;
  tax_treatment: "exclusive_of_gst" | "inclusive_of_gst";
  gst_rate_pct: string;
  effective_from: string;
  effective_to: string | null;
  notes: string;
}

export interface Part {
  id: string;
  customer_id: string;
  code: string;
  name: string;
  unit_of_measure: string;
  is_active: boolean;
}

export interface RoutingOperation {
  id: string;
  part_id: string;
  work_centre_id: string;
  sequence: number;
  setup_code: string;
  setup_name: string;
  revision: number;
  effective_from: string;
  effective_to: string | null;
  is_active: boolean;
}

export interface CycleTimeStandard {
  id: string;
  routing_operation_id: string;
  machine_id: string | null;
  standard_cycle_seconds: number;
  revision: number;
  effective_from: string;
  effective_to: string | null;
  reason: string;
}

export interface ShiftDefinition {
  id: string;
  code: string;
  name: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  nominal_minutes: number;
  is_active: boolean;
}

export interface CompanySettings {
  price_tax_treatment: string;
  default_price_uom: string;
  productive_time_mode: string;
  quality_cost_treatment: string;
  rework_treatment: string;
  downtime_allocation_method: string;
  other_downtime_policy: string;
  unallocated_downtime_policy: string;
  rounding_mode: string;
  currency_decimal_places: number;
  unit_cost_decimal_places: number;
  qty_reconciliation_mode: string;
  import_commit_mode: string;
  backdated_recalc_mode: string;
  include_material_cost: boolean;
  include_tooling_cost: boolean;
  external_llm_enabled: boolean;
  alert_thresholds_json: Record<string, string | number>;
  pilot_validators_json: Record<string, string>;
  confirmation_status_json: Record<string, string>;
}

export interface AuditLogEntry {
  id: string;
  company_id: string | null;
  actor_email: string;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
  request_id: string | null;
  created_at: string;
}
