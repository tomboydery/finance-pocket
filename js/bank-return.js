// The bank sends you back here (Enable Banking only accepts https addresses);
// this page passes the answer on to the desktop app on this computer. Nothing is
// stored or sent anywhere else: the code is only usable with the desktop app's key.
export const DESKTOP_APP = "http://localhost:8501/";

/** The desktop app's address with the bank's answer (code, state or error). */
export function forwardUrl(search, base = DESKTOP_APP) {
  const params = new URLSearchParams(search);
  const out = new URLSearchParams();
  for (const name of ["code", "state", "error", "error_description"]) {
    if (params.has(name)) out.set(name, params.get(name));
  }
  return out.has("state") ? `${base}?${out}` : "";
}

if (typeof document !== "undefined") {
  const target = forwardUrl(location.search);
  const link = document.getElementById("continue");
  const address = document.getElementById("address");
  if (target) {
    link.href = target;
    address.textContent = target;
    location.replace(target);
  } else {
    document.getElementById("waiting").hidden = true;
    document.getElementById("nothing").hidden = false;
  }
}
