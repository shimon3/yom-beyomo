// Reuses the site's own Hayom Yom endpoint logic (same source, same rights checks).
import { onRequestGet } from "../hayomyom.js";
export async function hayomyomSource(day) {
  const res = await onRequestGet({ request: new Request("https://internal/api/hayomyom?date=" + encodeURIComponent(day)) });
  if (!res.ok) throw new Error("hayomyom " + res.status);
  return res.json();
}
