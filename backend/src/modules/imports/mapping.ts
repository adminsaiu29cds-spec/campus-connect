/** Suggests which spreadsheet column feeds which field. Admin can change every suggestion. */
export const STUDENT_FIELDS = {
  prn: { label: "PRN / Registration number", required: true, hints: ["prn", "prnno", "prnnumber", "registrationnumber", "registrationno", "regno", "regnumber", "rollno", "rollnumber", "enrolmentno", "enrollmentno", "studentid", "urn", "id", "idno", "idnumber", "studentidno"] },
  fullName: { label: "Full name", required: true, hints: ["fullname", "studentname", "name", "nameofthestudent", "nameofstudent", "candidatename"] },
  section: { label: "Home section", required: true, hints: ["section", "sec", "homesection", "theorysection", "theorysec", "classsection", "division", "div"] },
  labSection: { label: "Lab section", required: false, hints: ["labsection", "labsec", "labgroup", "labbatch"] },
  collegeEmail: { label: "College email", required: false, hints: ["collegeemail", "collegeemailid", "universityemail", "officialemail", "saiuemail", "email", "emailid", "emailaddress", "mailid", "mail"] },
  personalEmail: { label: "Personal email", required: false, hints: ["personalemail", "personalemailid", "alternateemail", "personalmailid"] },
  phone: { label: "Phone", required: false, hints: ["phone", "phoneno", "phonenumber", "mobile", "mobileno", "mobilenumber", "contact", "contactno", "contactnumber", "studentmobile"] },
  dateOfBirth: { label: "Date of birth", required: false, hints: ["dateofbirth", "dob", "birthdate"] },
  gender: { label: "Gender", required: false, hints: ["gender", "sex"] },
  department: { label: "Department", required: false, hints: ["department", "dept", "branch", "school"] },
  programme: { label: "Programme", required: false, hints: ["programme", "program", "course", "degree"] },
  admissionYear: { label: "Admission year", required: false, hints: ["admissionyear", "yearofadmission", "batch", "yearofjoining", "joiningyear"] },
  yearOfStudy: { label: "Year of study", required: false, hints: ["yearofstudy", "year", "currentyear", "studyyear"] },
  semester: { label: "Current semester", required: false, hints: ["semester", "sem", "currentsemester"] },
} as const;
export type StudentField = keyof typeof STUDENT_FIELDS;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
export function guess(columns: string[]) {
  const out: Partial<Record<StudentField, string>> = {}, used = new Set<string>();
  const pass = (test: (c: string, h: string) => boolean) => {
    for (const [f, d] of Object.entries(STUDENT_FIELDS) as [StudentField, { hints: readonly string[] }][]) {
      if (out[f]) continue;
      for (const h of d.hints) { const c = columns.find((c) => !used.has(c) && test(squash(c), h)); if (c) { out[f] = c; used.add(c); break; } }
    }
  };
  pass((c, h) => c === h);
  pass((c, h) => h.length >= 5 && c.includes(h));
  return out;
}

/** "Section 3", "Sec-3", "S3" and "3" all mean Section 3. Letters are never guessed: Admin matches those. */
export function sectionNumber(v: string) {
  const m = /^(?:home\s*)?(?:section|sec|s)?[\s.:#-]*0*(\d{1,3})$/i.exec(v.trim());
  return m ? Number(m[1]) : null;
}
export function parseDate(v: string) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v), dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : [];
  if (!y) return null;
  const t = new Date(Date.UTC(+y, +m! - 1, +d!));
  return t.getUTCMonth() === +m! - 1 && t.getUTCDate() === +d! ? t : null;
}
const ROMAN: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8 };
export function smallNumber(v: string, max: number) {
  const s = v.trim().toLowerCase(), r = /\b(viii|vii|vi|iv|v|iii|ii|i)\b/.exec(s), n = Number(/\d+/.exec(s)?.[0] ?? (r ? ROMAN[r[1]!] : NaN));
  return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
}
