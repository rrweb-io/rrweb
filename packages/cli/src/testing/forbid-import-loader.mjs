const forbiddenSpecifiers = new Set([
  '@napi-rs/keyring',
  '@openclaw/fs-safe',
  'child_process',
  'commander',
  'env-paths',
  'fs',
  'fs/promises',
  'module',
  'open',
  'openid-client',
  'stream',
  'stream/consumers',
  'stream/promises',
  'stream/web',
  'node:child_process',
  'node:fs',
  'node:fs/promises',
  'node:module',
  'node:stream',
  'node:stream/consumers',
  'node:stream/promises',
  'node:stream/web',
]);

const fail = (operation) => {
  throw new Error(`Forbidden auth import side effect: ${operation}`);
};

const isForbiddenCliLayer = (specifier) =>
  specifier.includes('/replay/') || specifier.includes('/commands/');

const isForbiddenSpecifier = (specifier) =>
  forbiddenSpecifiers.has(specifier) ||
  specifier.startsWith('@napi-rs/keyring/') ||
  specifier.startsWith('@openclaw/fs-safe/') ||
  isForbiddenCliLayer(specifier);

if (!process.env.RRWEB_AUTH_IMPORT_LOADER_REGISTERED) {
  process.env.RRWEB_AUTH_IMPORT_LOADER_REGISTERED = '1';
  const [{ Server: HttpServer }, { Server: NetServer }] = await Promise.all([
    import('node:http'),
    import('node:net'),
  ]);
  if (typeof globalThis.Bun === 'undefined') {
    const { register, registerHooks } = await import('node:module');
    if (registerHooks) {
      registerHooks({ resolve });
    } else {
      register(import.meta.url, import.meta.url);
    }
  } else {
    const importGuardPlugin = {
      name: 'rrweb-auth-forbidden-imports',
      setup(builder) {
        const rejectForbidden = ({ path }) => {
          if (isForbiddenSpecifier(path)) {
            fail(`import ${path}`);
          }
          return undefined;
        };
        builder.onResolve({ filter: /.*/, namespace: 'file' }, rejectForbidden);
        builder.onResolve({ filter: /.*/, namespace: 'node' }, rejectForbidden);
        builder.onLoad(
          { filter: /\.[cm]?[jt]sx?$/, namespace: 'file' },
          async ({ path }) => {
            const contents = await globalThis.Bun.file(path).text();
            const extension = path.split('.').pop();
            const loader =
              extension === 'tsx' || extension === 'jsx' ? extension : 'ts';
            const imports = new globalThis.Bun.Transpiler({
              loader,
            }).scanImports(contents);
            for (const imported of imports) {
              if (isForbiddenSpecifier(imported.path)) {
                fail(`import ${imported.path}`);
              }
            }
            return { contents, loader };
          },
        );
      },
    };
    globalThis.__RRWEB_AUTH_IMPORT_GUARD_PLUGIN = importGuardPlugin;
    globalThis.Bun.plugin(importGuardPlugin);
  }

  Object.defineProperty(HttpServer.prototype, 'listen', {
    configurable: true,
    value: () => fail('http.Server.listen'),
    writable: true,
  });
  Object.defineProperty(NetServer.prototype, 'listen', {
    configurable: true,
    value: () => fail('net.Server.listen'),
    writable: true,
  });

  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get: () => fail('fetch'),
    set: () => fail('fetch assignment'),
  });

  for (const stream of ['stdin', 'stdout', 'stderr']) {
    Object.defineProperty(process, stream, {
      configurable: true,
      get: () => fail(`process.${stream}`),
    });
  }

  Object.defineProperty(process, 'on', {
    configurable: true,
    value: () => fail('process.on'),
    writable: true,
  });
  Object.defineProperty(process, 'addListener', {
    configurable: true,
    value: () => fail('process.addListener'),
    writable: true,
  });
  if (typeof globalThis.addEventListener === 'function') {
    Object.defineProperty(globalThis, 'addEventListener', {
      configurable: true,
      value: () => fail('globalThis.addEventListener'),
      writable: true,
    });
  }
}

export function resolve(specifier, context, nextResolve) {
  if (isForbiddenSpecifier(specifier)) {
    fail(`import ${specifier}`);
  }

  return nextResolve(specifier, context);
}
