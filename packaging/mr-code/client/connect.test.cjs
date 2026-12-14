const { test } = require("node:test");
const assert = require("node:assert/strict");
const destination = require("./connect.js");

test("normal launch always uses the server's Agent Code screen", () => {
  assert.equal(destination("example.org:8443"), "https://example.org:8443/qapps/code");
  assert.equal(destination("https://example.org/qapps/code/"), "https://example.org/qapps/code");
  assert.equal(destination("http://127.0.0.1:8080"), "http://127.0.0.1:8080/qapps/code");
  assert.equal(destination("example.org", true), "https://example.org/");
});

test("reject insecure remote hosts, credentials, pairing secrets and unrelated routes", () => {
  for (const url of [
    "http://example.org",
    "https://x:y@example.org",
    "https://example.org/#secret",
    "https://example.org/?token=x",
    "https://example.org/other",
    "file:///tmp/index",
    "javascript://example.org",
  ]) {
    assert.equal(destination(url), null);
  }
});
