"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { Role } from "@/lib/roles";
import type { ModuleKey } from "@/mocks/tenants";
import type { Family, FeeChallan, FeeChallanItem, Guardian, Payment, PaymentAllocation, SchoolData, Student } from "@/mocks/school-types";

// Prototype only: this school's mock data in React state for the admin area. Changes (new student,
// challans, payments, reversals) are kept while you click around and reset on a full page reload.
// Planned: API calls + server state; the screens keep the same shape.

type Store = {
  data: SchoolData;
  role: Role;
  modules: ModuleKey[];
  newId: (kind: string) => string;
  addStudent: (rows: { student: Student; family?: Family; guardian?: Guardian }) => void;
  addChallans: (rows: { challans: FeeChallan[]; items: FeeChallanItem[] }) => void;
  addPayment: (rows: { payment: Payment; allocations: PaymentAllocation[] }) => void;
};

const StoreContext = createContext<Store | null>(null);

export function SchoolStoreProvider({
  initial,
  role,
  modules,
  children,
}: {
  initial: SchoolData;
  role: Role;
  modules: ModuleKey[];
  children: ReactNode;
}) {
  const [data, setData] = useState(initial);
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

  const value = useMemo(
    () => ({ data, role, modules, newId, addStudent, addChallans, addPayment }),
    [data, role, modules, newId, addStudent, addChallans, addPayment],
  );
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useSchoolStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useSchoolStore must be used inside SchoolStoreProvider");
  return store;
}
