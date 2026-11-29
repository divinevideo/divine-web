const STORAGE_KEY = 'openSignup';
let requestedInPage = false;

function withSignupStorage<T>(operation: (storage: Storage) => T): T | undefined {
  try {
    return operation(window.sessionStorage);
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'SecurityError') {
      throw error;
    }
  }
}

export function requestSignupDialog(): void {
  withSignupStorage((storage) => storage.setItem(STORAGE_KEY, '1'));
  requestedInPage = true;
}

export function consumeSignupDialogRequest(): boolean {
  const fromPage = requestedInPage;
  requestedInPage = false;
  const fromStorage = withSignupStorage((storage) => {
    if (!storage.getItem(STORAGE_KEY)) return false;
    storage.removeItem(STORAGE_KEY);
    return true;
  });

  return fromPage || fromStorage === true;
}
