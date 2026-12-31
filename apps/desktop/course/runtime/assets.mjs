import { readFile } from 'node:fs/promises';
const policy =
  "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self'; worker-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'";
export const origin = 'https://compute.invalid';
export async function asset(url) {
  const u = new URL(url);
  const name = u.pathname.slice(1);
  if (u.origin !== origin || (name && !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(name)))
    return new Response(null, { status: 403 });
  const mime = !name
    ? 'text/html'
    : name.endsWith('.js')
    ? 'text/javascript'
    : name.endsWith('.wasm')
    ? 'application/wasm'
    : 'application/octet-stream';
  try {
    const body = !name
      ? '<!doctype html><script src="/runner.js"></script>'
      : await readFile(
          new URL(
            (['worker.js', 'runner.js'].includes(name) ? './' : '../dist/python/') + name,
            import.meta.url
          )
        );
    return new Response(body, { headers: { 'Content-Type': mime, 'Content-Security-Policy': policy } });
  } catch {
    return new Response(null, { status: 404 });
  }
}
