// Shapes of one school's data for the Phase 0A prototype, following docs/DB-ARCHITECTURE.md §6
// (tenant_id and audit columns left out: everything here belongs to one school).
// Money is integer paisa (`amount_minor`, Rs 1 = 100). Kept as `number` so it passes from server to
// client as plain JSON; lib/fees.ts rejects non-integers. The real API will send integers too.

export type SchoolClass = { id: string; name: string; level_order: number };
export type Section = { id: string; class_id: string; name: string };

export type Family = { id: string; family_no: string; primary_phone: string; address: string };

export type GuardianRelation = "father" | "mother" | "guardian";
export type Guardian = {
  id: string;
  family_id: string;
  first_name: string;
  last_name: string;
  phone: string;
  cnic: string | null;
  relation: GuardianRelation;
};

export type StudentStatus = "active" | "inactive" | "alumni";
export type Gender = "male" | "female";

/** `section_id` is the current enrollment (planned: `enrollments` row for the current session). */
export type Student = {
  id: string;
  admission_no: string;
  family_id: string;
  first_name: string;
  last_name: string;
  dob: string;
  gender: Gender;
  form_b_no: string | null;
  status: StudentStatus;
  admitted_on: string;
  section_id: string;
};

export type FeeHead = { id: string; name: string; frequency: "monthly" };
export type FeeStructure = { class_id: string; fee_head_id: string; amount_minor: number };

/** total / paid / status are not stored here: they are computed from items and allocations (lib/fees.ts). */
export type FeeChallan = {
  id: string;
  challan_no: string;
  family_id: string | null;
  period: string; // yyyy-mm
  issue_date: string;
  due_date: string;
};

/** A "previous balance" line has `carried_from_challan_id` and is not part of this challan's own total. */
export type FeeChallanItem = {
  id: string;
  challan_id: string;
  student_id: string;
  fee_head_id: string | null;
  description: string;
  amount_minor: number;
  carried_from_challan_id: string | null;
};

export type PaymentMethod = "cash" | "bank";

/** A reversal is a new payment with a negative amount and `reverses_payment_id` set (RULES R4.2). */
export type Payment = {
  id: string;
  receipt_no: string;
  method: PaymentMethod;
  amount_minor: number;
  received_at: string;
  received_by: string;
  reference: string | null;
  reverses_payment_id: string | null;
  reason: string | null;
};

export type PaymentAllocation = { payment_id: string; challan_id: string; amount_minor: number };

export type Ledger = {
  challans: FeeChallan[];
  items: FeeChallanItem[];
  payments: Payment[];
  allocations: PaymentAllocation[];
};

export type SchoolData = Ledger & {
  today: string; // fixed "today" for the prototype
  classes: SchoolClass[];
  sections: Section[];
  families: Family[];
  guardians: Guardian[];
  students: Student[];
  fee_heads: FeeHead[];
  fee_structures: FeeStructure[];
  attendance_today: { present: number; total: number };
};
