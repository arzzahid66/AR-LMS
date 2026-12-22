// One school's mock data (Phase 0A): classes, families, guardians, ~30 students and a fee ledger.
// Each demo school has its own data. Some names (e.g. "Ayesha Khan") and admission numbers appear in
// both schools on purpose: records are never matched across schools (RULES R1.6).
// The fee ledger is built with lib/fees.ts so its numbers follow the same rules as the screens.
// Attendance: past school days (Mon-Fri) from 2 Nov; today only for the class the mock teacher already marked.

import { buildChallans, payableMinor, recordPayment } from "@/lib/fees";
import type {
  Announcement,
  AttendanceRecord,
  AttendanceStatus,
  Family,
  Guardian,
  Ledger,
  SchoolData,
  SchoolClass,
  Section,
  Student,
} from "@/mocks/school-types";

type Config = {
  slug: string;
  classes: string[];
  lastNames: string[];
  fathers: string[];
  boys: string[];
  girls: string[];
  tuitionRupees: number[]; // per class
  attendance: { present: number; total: number };
  teacherName: string;
  teacherSections: number[]; // indexes into the sections list
  markedTodaySection: number | null;
  announcements: Omit<Announcement, "id">[];
};

const TODAY = "2026-12-22";
const NETWORKS = ["0300", "0312", "0333", "0345", "0321"];
const pad = (n: number, len: number) => String(n).padStart(len, "0");

function buildSchool(cfg: Config): SchoolData {
  const s = cfg.slug;
  const classes: SchoolClass[] = cfg.classes.map((name, i) => ({ id: `${s}-cls-${i + 1}`, name, level_order: i + 1 }));
  // Section A for every class, plus a B section for the first class: 6 sections of 5 students.
  const sections: Section[] = [
    ...classes.map((c) => ({ id: `${c.id}-a`, class_id: c.id, name: "A" })),
    { id: `${classes[0].id}-b`, class_id: classes[0].id, name: "B" },
  ];
  const sectionOrder = [sections[0], sections[5], sections[1], sections[2], sections[3], sections[4]];

  const families: Family[] = [];
  const guardians: Guardian[] = [];
  for (let f = 0; f < 20; f++) {
    const phone = `${NETWORKS[f % 5]}-${pad(4512300 + f * 137, 7)}`;
    const family: Family = { id: `${s}-fam-${f + 1}`, family_no: `F-${pad(f + 1, 3)}`, primary_phone: phone, address: `House ${f + 12}, Street ${(f % 7) + 1}` };
    families.push(family);
    guardians.push({
      id: `${s}-grd-${f + 1}`,
      family_id: family.id,
      first_name: cfg.fathers[f % cfg.fathers.length],
      last_name: cfg.lastNames[f % cfg.lastNames.length],
      phone,
      cnic: `35202-${pad(1234500 + f, 7)}-${f % 10}`,
      relation: "father",
    });
  }

  // Students i and i+20 (i < 10) are siblings in different classes.
  const students: Student[] = [];
  for (let i = 0; i < 30; i++) {
    const f = i % 20;
    const section = sectionOrder[Math.floor(i / 5)];
    const level = classes.find((c) => c.id === section.class_id)!.level_order;
    const girl = i % 2 === 0;
    const names = girl ? cfg.girls : cfg.boys;
    students.push({
      id: `${s}-stu-${pad(i + 1, 2)}`,
      admission_no: String(1001 + i),
      family_id: families[f].id,
      first_name: names[Math.floor(i / 2) % names.length],
      last_name: cfg.lastNames[f % cfg.lastNames.length],
      dob: `${2026 - 5 - level}-${pad((i % 12) + 1, 2)}-${pad((i % 27) + 1, 2)}`,
      gender: girl ? "female" : "male",
      form_b_no: null,
      status: i === 29 ? "inactive" : "active",
      admitted_on: `${2026 - level}-04-01`,
      section_id: section.id,
    });
  }

  const fee_heads = [
    { id: `${s}-head-tuition`, name: "Tuition fee", frequency: "monthly" as const },
    { id: `${s}-head-lab`, name: "Computer lab", frequency: "monthly" as const },
  ];
  const fee_structures = classes.flatMap((c, i) => [
    { class_id: c.id, fee_head_id: fee_heads[0].id, amount_minor: cfg.tuitionRupees[i] * 100 },
    ...(c.level_order >= 3 ? [{ class_id: c.id, fee_head_id: fee_heads[1].id, amount_minor: 50000 }] : []),
  ]);

  // Ledger: November for every active student, then payments, then December (not for the last class,
  // so "Generate challans" has something to do), then December payments.
  let ledger: Ledger = { challans: [], items: [], payments: [], allocations: [] };
  let idSeq = 0;
  const newId = () => `${s}-fee-${++idSeq}`;
  let receiptSeq = 0;
  const classIdOf = (st: Student) => sections.find((x) => x.id === st.section_id)!.class_id;
  const active = students.filter((st) => st.status === "active");

  const issue = (period: string, list: Student[], issueDate: string, dueDate: string) => {
    let no = 0;
    const built = buildChallans(ledger, {
      students: list,
      classIdOf,
      structures: fee_structures,
      heads: fee_heads,
      period,
      issue_date: issueDate,
      due_date: dueDate,
      newId,
      nextChallanNo: () => `CH-${period.slice(2, 4)}${period.slice(5)}-${pad(++no, 4)}`,
    });
    ledger = { ...ledger, challans: [...ledger.challans, ...built.challans], items: [...ledger.items, ...built.items] };
    return built.challans;
  };
  const pay = (challanId: string, amount: number, day: string, i: number) => {
    const rows = recordPayment(ledger, challanId, {
      id: newId(),
      receipt_no: `R-${pad(++receiptSeq, 5)}`,
      method: i % 4 === 0 ? "bank" : "cash",
      amount_minor: amount,
      received_at: `${day}T10:${pad(i % 60, 2)}:00+05:00`,
      received_by: "admin",
      reference: i % 4 === 0 ? `TRX${pad(880000 + i, 6)}` : null,
    });
    ledger = { ...ledger, payments: [...ledger.payments, rows.payment], allocations: [...ledger.allocations, ...rows.allocations] };
  };

  issue("2026-11", active, "2026-11-01", "2026-11-10").forEach((c, i) => {
    if (i % 5 === 0) return; // unpaid -> overdue, carried to December
    const due = payableMinor(ledger, c.id);
    pay(c.id, i % 7 === 3 ? Math.floor(due / 200) * 100 : due, `2026-11-${pad(3 + (i % 7), 2)}`, i);
  });
  const lastClass = classes[classes.length - 1].id;
  issue("2026-12", active.filter((st) => classIdOf(st) !== lastClass), "2026-12-01", "2026-12-28").forEach((c, i) => {
    if (i % 3 === 0) pay(c.id, payableMinor(ledger, c.id), `2026-12-${pad(2 + (i % 18), 2)}`, i);
    else if (i % 4 === 1) pay(c.id, 100000, `2026-12-${pad(2 + (i % 18), 2)}`, i);
  });

  // Attendance history. Deterministic pattern: ~5% absent, ~6% late, ~2% on leave.
  const markedBy = `${s}-teacher`;
  const attendance: AttendanceRecord[] = [];
  const statusFor = (i: number, day: number): AttendanceStatus => {
    const h = (i * 31 + day * 17 + i * day) % 100;
    return h < 5 ? "absent" : h < 11 ? "late" : h < 13 ? "leave" : "present";
  };
  let day = 0;
  for (let t = Date.UTC(2026, 10, 2); t < Date.UTC(2026, 11, 22); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    const date = d.toISOString().slice(0, 10);
    day++;
    active.forEach((st, i) => {
      const status = statusFor(i, day);
      const minute = status === "late" ? 40 : 5;
      attendance.push({ student_id: st.id, date, status, source: "manual", marked_by: markedBy, marked_at: `${date}T08:${pad(minute, 2)}:00+05:00` });
    });
  }
  if (cfg.markedTodaySection !== null) {
    const sectionId = sections[cfg.markedTodaySection].id;
    active.forEach((st, i) => {
      if (st.section_id !== sectionId) return;
      const status = i % 4 === 1 ? "late" : "present";
      attendance.push({ student_id: st.id, date: TODAY, status, source: "manual", marked_by: markedBy, marked_at: `${TODAY}T08:10:00+05:00` });
    });
  }

  return {
    ...ledger,
    attendance,
    notifications: [],
    attendance_saves: [],
    announcements: cfg.announcements.map((a, i) => ({ id: `${s}-ann-${i + 1}`, ...a })),
    session: {
      teacher_name: cfg.teacherName,
      teacher_section_ids: cfg.teacherSections.map((n) => sections[n].id),
      parent_family_id: families[0].id,
    },
    today: TODAY,
    classes,
    sections,
    families,
    guardians,
    students,
    fee_heads,
    fee_structures,
    attendance_today: cfg.attendance,
  };
}

const CONFIGS: Config[] = [
  {
    slug: "al-noor",
    classes: ["Class 1", "Class 2", "Class 3", "Class 4", "Class 5"],
    lastNames: ["Khan", "Ahmed", "Malik", "Hussain", "Qureshi", "Butt", "Raza", "Siddiqui", "Iqbal", "Sheikh"],
    fathers: ["Imran", "Tariq", "Asif", "Naveed", "Kashif", "Shahid", "Faisal", "Zahid", "Arif", "Rashid"],
    boys: ["Ali", "Hamza", "Usman", "Bilal", "Saad", "Hassan", "Zain", "Umar", "Talha", "Fahad", "Rayan", "Ahmed", "Haris", "Danish", "Shayan"],
    girls: ["Ayesha", "Fatima", "Zainab", "Maryam", "Hira", "Aiman", "Sana", "Iqra", "Areeba", "Mahnoor", "Hafsa", "Noor", "Laiba", "Anaya", "Eman"],
    tuitionRupees: [2500, 2800, 3000, 3200, 3500],
    attendance: { present: 27, total: 29 },
    teacherName: "Saima Rafiq",
    teacherSections: [0, 3], // Class 1 A (not marked yet today), Class 4 A (marked at 08:10)
    markedTodaySection: 3,
    announcements: [
      { title: "Winter break", body: "School is closed from 25 December to 1 January.", publish_at: "2026-12-20T09:00:00+05:00" },
      { title: "Parent-teacher meeting", body: "Saturday 9 January, 9 am to 12 pm.", publish_at: "2026-12-15T09:00:00+05:00" },
    ],
  },
  {
    slug: "city-grammar",
    classes: ["Nursery", "Prep", "Grade 1", "Grade 2", "Grade 3"],
    lastNames: ["Khan", "Javed", "Aslam", "Mirza", "Chaudhry", "Abbasi", "Shah", "Rana", "Akhtar", "Baig"],
    fathers: ["Waqas", "Adnan", "Sohail", "Junaid", "Nadeem", "Kamran", "Saqib", "Irfan", "Yasir", "Atif"],
    boys: ["Ali", "Ibrahim", "Abdullah", "Musa", "Yahya", "Hadi", "Arham", "Rohan", "Saim", "Taha", "Ammar", "Zaid", "Shahzaib", "Hammad", "Arsalan"],
    girls: ["Ayesha", "Alishba", "Hoorain", "Minahil", "Rida", "Dua", "Inaya", "Zoya", "Mehwish", "Komal", "Rabia", "Hania", "Amna", "Esha", "Sidra"],
    tuitionRupees: [4000, 4200, 4500, 4800, 5000],
    attendance: { present: 26, total: 29 },
    teacherName: "Nadia Hassan",
    teacherSections: [0], // Nursery A
    markedTodaySection: null,
    announcements: [
      { title: "Winter uniform", body: "Please send children in winter uniform from Monday.", publish_at: "2026-12-21T08:00:00+05:00" },
      { title: "Sports day", body: "Sports day is on 15 January. Parents are welcome.", publish_at: "2026-12-18T08:00:00+05:00" },
      { title: "Fee reminder", body: "December fee is due by 28 December.", publish_at: "2026-12-10T08:00:00+05:00" },
    ],
  },
];

const cache = new Map<string, SchoolData>();

/** This school's data only. Planned: many API calls (students, challans, …), all scoped to the tenant. */
export function getSchoolData(slug: string): SchoolData {
  if (!cache.has(slug)) {
    const cfg = CONFIGS.find((c) => c.slug === slug);
    if (!cfg) throw new Error(`no mock data for school ${slug}`);
    cache.set(slug, buildSchool(cfg));
  }
  return cache.get(slug)!;
}
