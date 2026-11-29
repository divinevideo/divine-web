const STORAGE_KEY = 'openSignup';

let pendingInMemory = false;

export function requestRegistrationDialog(): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, '1');
  } catch {
    pendingInMemory = true;
  }
}

export function consumeRegistrationDialogRequest(): boolean {
  const pending = pendingInMemory;
  pendingInMemory = false;

  try {
    if (window.sessionStorage.getItem(STORAGE_KEY)) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      return true;
    }
  } catch {
    return pending;
  }

  return pending;
}
