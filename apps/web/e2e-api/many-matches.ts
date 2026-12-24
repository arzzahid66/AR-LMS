// "More than 20 matches" needs 21 students with one name. They are made once in city-grammar and reused,
// so the check also works on a fresh database.
type Call = (method: string, path: string, data?: unknown) => Promise<unknown>;

const NAME = "Zzmatch";
const CLASS = "Search Matches";

/** Returns the search text that matches at least 21 students. */
export async function manyMatches(api: Call): Promise<string> {
  type Klass = { id: string; name: string; sections?: { id: string; student_count: number }[] };
  const branch = ((await api("GET", "/branches")) as { id: string; is_main: boolean }[]).find((b) => b.is_main)!.id;
  const klass =
    ((await api("GET", "/students/classes")) as Klass[]).find((c) => c.name === CLASS) ??
    ((await api("POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch })) as Klass);
  const found = klass.sections?.[0];
  const section = found?.id ?? ((await api("POST", "/students/sections", { name: "A", class_id: klass.id })) as { id: string }).id;
  for (let n = (found?.student_count ?? 0) + 1; n <= 21; n++) {
    const guardians = [{ first_name: "Guardian", relation: "father" }];
    await api("POST", "/students", { first_name: NAME, last_name: `Student ${n}`, section_id: section, roll_no: n, guardians });
  }
  return NAME;
}
