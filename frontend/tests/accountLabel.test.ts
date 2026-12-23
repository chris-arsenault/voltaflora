import { expect, test } from "vitest";
import { resolveAccountLabel } from "../src/catalog/auth";

const username = "Google_123456789012345678901";
const token = `e30.${btoa(JSON.stringify({ username }))}.sig`;

test("Google sign-in shows the person's name without a handle prefix", () => {
  const profile = { "cognito:username": username, name: "  Zoë Wu  ", email: "zoe@example.com" };
  expect(resolveAccountLabel(profile, token)).toBe("Zoë Wu");
});

test("missing names never expose generated provider IDs", () => {
  const profile = { "cognito:username": username, name: " ", email: "zoe@example.com" };
  expect(resolveAccountLabel(profile, token)).toBe("zoe");
  expect(resolveAccountLabel({ preferred_username: "github_1234" }, token)).toBe("Account");
});

test("real handles retain the @ prefix when there is no profile name", () => {
  expect(resolveAccountLabel({ preferred_username: "studio_maker" }, token)).toBe("@studio_maker");
  expect(resolveAccountLabel({ "cognito:username": "sam" }, "")).toBe("@sam");
});
