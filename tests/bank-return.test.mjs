// The https return page forwards only the bank's answer to the desktop app.
import test from "node:test";
import assert from "node:assert/strict";
import { forwardUrl } from "../js/bank-return.js";

test("passes code and state on to the desktop app", () => {
  assert.equal(forwardUrl("?code=abc&state=xyz"), "http://localhost:8501/?code=abc&state=xyz");
});

test("passes a refusal on, and drops anything else", () => {
  assert.equal(forwardUrl("?error=access_denied&state=xyz&utm=1"), "http://localhost:8501/?state=xyz&error=access_denied");
});

test("nothing to forward without a state", () => {
  assert.equal(forwardUrl(""), "");
  assert.equal(forwardUrl("?code=abc"), "");
});
