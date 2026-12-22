"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { Role } from "@/lib/roles";
import type { ModuleKey } from "@/mocks/tenants";
import type {
  AttendanceLedger,
  Family,
  FeeChallan,
  FeeChallanItem,
  Guardian,
  OmittableKey,
  Payment,
  PaymentAllocation,
  SchoolData,
  SchoolView,
  Student,
} from "@/mocks/school-types";

// Prototype only: this school's mock data in React state for one area (admin, teacher or parent; each
// layout passes only what that login may see). Changes (new student, challans, payments, reversals,
// attendance) are kept while you click around and reset on a full page reload or sign-out.
// Planned: API calls + server state; the screens keep the same shape.

type Store = {
  data: SchoolData;
  role: Role;
  modules: ModuleKey[];
  newId: (kind: string) => string;
  addStudent: (rows: { student: Student; family?: Family; guardian?: Guardian }) => void;
  addChallans: (rows: { challans: FeeChallan[]; items: FeeChallanItem[] }) => void;
  addPayment: (rows: { payment: Payment; allocations: PaymentAllocation[] }) => void;
  updateAttendance: (change: (ledger: AttendanceLedger) => AttendanceLedger) => void;
};

const StoreContext = createContext<Store | null>(null);

const EMPTY: Pick<SchoolData, OmittableKey> = {
  families: [],
  guardians: [],
  fee_heads: [],
  fee_structures: [],
  challans: [],
  items: [],
  payments: [],
  allocations: [],
  notifications: [],
  attendance_saves: [],
  announcements: [],
  attendance_today: { present: 0, total: 0 },
};

export function SchoolStoreProvider({
  initial,
  role,
  modules,
  children,
}: {
  initial: SchoolView;
  role: Role;
  modules: ModuleKey[];
  children: ReactNode;
}) {
  // Fields a view left out (e.g. fees for a teacher) start empty here, so they are never sent to the browser.
  const [data, setData] = useState<SchoolData>(() => ({ ...EMPTY, ...initial }));
  const seq = useRef(0);
  const newId = useCallback((kind: string) => `new-${kind}-${Date.now().toString(36)}-${++seq.current}`, []);

  const addStudent = useCallback<Store["addStudent"]>(({ student, family, guardian }) => {
    setData((d) => ({
      ...d,
      students: [...d.students, student],
      families: family ? [...d.families, family] : d.families,
      guardians: guardian ? [...d.guardians, guardian] : d.guardians,
    }));
  }, []);
  const addChallans = useCallback<Store["addChallans"]>(({ challans, items }) => {
    setData((d) => ({ ...d, challans: [...d.challans, ...challans], items: [...d.items, ...items] }));
  }, []);
  const addPayment = useCallback<Store["addPayment"]>(({ payment, allocations }) => {
    setData((d) => ({ ...d, payments: [...d.payments, payment], allocations: [...d.allocations, ...allocations] }));
  }, []);

  const updateAttendance = useCallback<Store["updateAttendance"]>((change) => {
    setData((d) => ({ ...d, ...change({ attendance: d.attendance, notifications: d.notifications, attendance_saves: d.attendance_saves }) }));
  }, []);

  const value = useMemo(
    () => ({ data, role, modules, newId, addStudent, addChallans, addPayment, updateAttendance }),
    [data, role, modules, newId, addStudent, addChallans, addPayment, updateAttendance],
  );
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useSchoolStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useSchoolStore must be used inside SchoolStoreProvider");
  return store;
}
