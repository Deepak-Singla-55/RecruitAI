export async function api(path, method = "GET", body) {
  const form = body instanceof FormData;
  const response = await fetch("/api/" + path, {
    method,
    headers: form ? {} : { "Content-Type": "application/json" },
    body: form ? body : JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const err = Error(
      result?.error || "API unavailable. Check backend connection.",
    );
    err.status = response.status;
    throw err;
  }
  return result;
}
export function localParts(iso) {
  if (!iso) return {};
  const d = new Date(iso);
  const value = new Date(
    d.getTime() - d.getTimezoneOffset() * 60000,
  ).toISOString();
  return { meeting: value.slice(0, 10), time: value.slice(11, 16) };
}
