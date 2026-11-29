// Repository-only files (sources, tests, tooling) are not part of the public site.
export const onRequest = () => new Response("Not found", { status: 404, headers: { "x-robots-tag": "noindex", "cache-control": "no-store" } });
