const STORAGE_KEY = 'openSignup';
const SIGNIN_STORAGE_KEY = 'openSignin';

let pendingInMemory = false;
let pendingSignInInMemory = false;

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

export function requestSignInDialog(): void {
  try {
    window.sessionStorage.setItem(SIGNIN_STORAGE_KEY, '1');
  } catch {
    pendingSignInInMemory = true;
  }
}

export function consumeSignInDialogRequest(): boolean {
  const pending = pendingSignInInMemory;
  pendingSignInInMemory = false;

  try {
    if (window.sessionStorage.getItem(SIGNIN_STORAGE_KEY)) {
      window.sessionStorage.removeItem(SIGNIN_STORAGE_KEY);
      return true;
    }
  } catch {
    return pending;
  }

  return pending;
}
