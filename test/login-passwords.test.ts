import bcrypt from "bcryptjs";
import { expect, it } from "vitest";
import { compareLoginPassword } from "../server/login-passwords.ts";

it("verifies a burst of existing bcrypt hashes without mixing results", async () => {
  const hash = bcrypt.hashSync("test password", 4);
  const matches = Array.from({ length: 24 }, (_, i) => i % 3 === 0);
  await expect(Promise.all(matches.map((correct) =>
    compareLoginPassword(correct ? "test password" : "wrong password", hash),
  ))).resolves.toEqual(matches);
});
