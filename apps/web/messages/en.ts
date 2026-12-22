// English UI strings. Add `ur.ts` with the same keys for Urdu (RTL) later.
// Use {name} placeholders for values.
export const en = {
  "app.loading": "Loading…",
  "app.errorTitle": "Something went wrong",
  "app.errorBody": "Please try again. If it keeps happening, contact your school office.",
  "app.retry": "Try again",
  "app.notFoundTitle": "Page not found",
  "app.notFoundBody": "This page does not exist or is not switched on for your school.",
  "app.goHome": "Go to start",
  "app.poweredBy": "Powered by {name}",

  "login.title": "Sign in",
  "login.prototypeNotice": "Prototype with sample data. No real accounts or passwords.",
  "login.chooseRole": "Sign in as",
  "login.platformHeading": "Platform (our team only)",
  "login.switchSchool": "Demo: switch school",

  "role.super_admin": "Super admin",
  "role.admin": "School admin",
  "role.accountant": "Accountant",
  "role.teacher": "Teacher",
  "role.parent": "Parent",

  "nav.menu": "Main menu",
  "nav.home": "Home",
  "nav.dashboard": "Dashboard",
  "nav.students": "Students",
  "nav.attendance": "Attendance",
  "nav.fees": "Fees",
  "nav.announcements": "Announcements",
  "nav.settings": "Settings",
  "nav.schools": "Schools",
  "nav.featureFlags": "Feature flags",

  "shell.signOut": "Sign out",
  "shell.signedInAs": "Signed in as {role}",
  "shell.platformConsole": "Platform console",

  "home.welcome": "Welcome",
  "home.body": "You are signed in as {role} at {school}.",
  "placeholder.body": "This screen is coming in the next slice.",
} as const;

export type MessageKey = keyof typeof en;
