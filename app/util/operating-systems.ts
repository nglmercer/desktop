export enum OS {
  Windows = 'win32',
  Mac = 'darwin',
  Linux = 'linux',
}

type TOSHandlerMap<TReturn> = { [os in OS]?: (() => TReturn) | TReturn };

export function byOS<TReturn>(handlers: TOSHandlerMap<TReturn>): TReturn {
  // Linux generally uses the same window geometry and process model as Windows
  // in this codebase. Platform-specific capture types should provide an
  // explicit Linux handler instead of relying on this compatibility fallback.
  const handler = handlers[process.platform as OS] ?? handlers[OS.Windows];

  if (typeof handler === 'function') return (handler as () => TReturn)();

  return handler as TReturn;
}

export function getOS() {
  return process.platform as OS;
}
