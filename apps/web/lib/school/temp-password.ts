import { randomInt } from "node:crypto";

// No 0/O/1/l/I: the password is read out or copied by a person.
const ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** `Xk7m-Qp2w-Rt9n` style: 12 random characters in 3 groups. Passes the API's rules (10+ chars, not common, no username). */
export function generateTempPassword(username: string, pick: (max: number) => number = randomInt): string {
  for (;;) {
    const group = () => Array.from({ length: 4 }, () => ALPHABET[pick(ALPHABET.length)]).join("");
    const password = `${group()}-${group()}-${group()}`;
    if (!password.toLowerCase().includes(username.toLowerCase())) return password;
  }
}
