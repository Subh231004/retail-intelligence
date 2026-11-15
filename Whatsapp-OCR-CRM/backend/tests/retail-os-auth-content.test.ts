import { test } from "node:test";
import assert from "node:assert";
import fs from "fs";
import path from "path";

const frontendRoot = path.resolve(__dirname, "../../frontend/app/(auth)");
const sharedCss = path.join(frontendRoot, "_components/retail-os-auth.css");
const shell = path.join(frontendRoot, "_components/RetailOSAuthShell.tsx");
const login = path.join(frontendRoot, "login/page.tsx");
const signup = path.join(frontendRoot, "signup/page.tsx");
const forgot = path.join(frontendRoot, "forgot-password/page.tsx");
const reset = path.join(frontendRoot, "reset-password/page.tsx");

test("auth shell exists with correct logo (rounded Q) and v4 gradient", () => {
  assert.ok(fs.existsSync(sharedCss), "retail-os-auth.css exists");
  assert.ok(fs.existsSync(shell), "RetailOSAuthShell.tsx exists");
  const css = fs.readFileSync(sharedCss, "utf8");
  assert.match(css, /--sky:#A7D8FF/, "sky color");
  assert.match(css, /linear-gradient\(160deg, #2f5fa8/, "v4 panel gradient");
  const shellContent = fs.readFileSync(shell, "utf8");
  assert.match(shellContent, /Q40,22 75,22/, "rounded Q logo");
  assert.match(shellContent, /blueGrad/, "blueGrad");
  assert.match(shellContent, /Retail OS helps businesses automate operations/, "updated hero body");
});

test("login uses shared shell and has tabs + inputs", () => {
  const c = fs.readFileSync(login, "utf8");
  assert.match(c, /RetailOSAuthShell/, "uses shared shell");
  assert.match(c, /Log in/, "has Log in tab");
  assert.match(c, /Create account/, "has Create account tab");
  assert.match(c, /login-email-input/, "has email test id");
  assert.match(c, /login-password-input/, "has password test id");
  assert.match(c, /Forgot Password\?/, "has forgot link");
});

test("signup uses shared shell and has all fields + OTP", () => {
  const c = fs.readFileSync(signup, "utf8");
  assert.match(c, /RetailOSAuthShell/, "uses shared shell");
  assert.match(c, /Business name/, "has business name");
  assert.match(c, /Your name/, "has your name");
  assert.match(c, /signup-email-input/, "has email");
  assert.match(c, /signup-password-input/, "has password");
  assert.match(c, /signup-terms-checkbox/, "has terms");
  assert.match(c, /Verify your email/, "has OTP modal");
});

test("forgot-password and reset-password re-skinned to match theme", () => {
  const f = fs.readFileSync(forgot, "utf8");
  const r = fs.readFileSync(reset, "utf8");
  assert.match(f, /RetailOSAuthShell/, "forgot uses shell");
  assert.match(r, /RetailOSAuthShell/, "reset uses shell");
  assert.match(f, /Send 6-digit code/, "forgot button");
  assert.match(r, /Set a new password/, "reset has set new password");
  assert.match(r, /6-digit code/, "reset has OTP");
});
