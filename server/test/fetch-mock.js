// Tests never touch a database file.
process.env.DB_PATH ??= ':memory:';

// Test helper: replaces global fetch with a router of canned responses.
// No test ever reaches the network.
//
//   const mock = mockFetch([
//     [/api\.torbox\.app\/.*checkcached/, () => ({ data: [] })],
//     [(url) => url.includes('cinemeta'), () => ({ meta: { name: 'X' } })],
//   ]);
//   ... mock.calls -> [{ url, init }] ; mock.restore()
//
// A handler returns a JSON body, or { status, body } via reply(), or throws.
// Unmatched URLs get a 404 so a missing route fails loudly in assertions.

export function reply(status, body) {
  return { __reply: true, status, body };
}

export function mockFetch(routes = []) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    for (const [match, handler] of routes) {
      const hit = typeof match === 'function' ? match(url, init) : match.test(url);
      if (!hit) continue;
      const out = await handler(url, init);
      const { status, body } = out && out.__reply ? out : { status: 200, body: out };
      return new Response(body === undefined ? '' : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ error: 'unmocked', url }), { status: 404 });
  };
  return {
    calls,
    urls: (re) => calls.map((c) => c.url).filter((u) => !re || re.test(u)),
    restore() {
      globalThis.fetch = original;
    },
  };
}

// Silence the addon's console.warn/error noise for one test.
export function quiet(t) {
  const { warn, error } = console;
  console.warn = () => {};
  console.error = () => {};
  t.after(() => {
    console.warn = warn;
    console.error = error;
  });
}

export const hash = (c) => c.repeat(40);
