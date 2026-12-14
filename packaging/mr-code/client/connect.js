function destination(input, legacy) {
  const url = new URL(input.trim().includes("://") ? input.trim() : "https://" + input.trim());
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (!["/", "/qapps/code", "/qapps/code/"].includes(url.pathname)) return null;
  return url.origin + (legacy ? "/" : "/qapps/code");
}

if (typeof module !== "undefined") module.exports = destination;
else {
  const input = document.querySelector("input");
  const output = document.querySelector("output");
  try {
    input.value = localStorage.getItem("server") || "";
  } catch {}
  document.querySelector("form").onsubmit = (event) => {
    event.preventDefault();
    let target;
    const legacy = event.submitter?.id === "legacy";
    try {
      target = destination(input.value, legacy);
    } catch {}
    if (!target) {
      output.textContent =
        "Use an HTTPS server address without credentials, tokens or extra paths.";
      return;
    }
    if (!legacy) {
      try {
        localStorage.setItem("server", new URL(target).origin);
      } catch {}
    }
    location.assign(target);
  };
}
