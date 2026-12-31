import { UploadSimple } from '@phosphor-icons/react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface KeySignInProps {
  disabled: boolean;
  onImport: (key: string) => void;
}

export function KeySignIn({ disabled, onImport }: KeySignInProps) {
  const { t } = useTranslation();
  const fileInput = useRef<HTMLInputElement>(null);
  const worker = useRef<Worker>();
  const active = useRef(false);
  const [value, setValue] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const encrypted = value.trim().startsWith('ncryptsec1');

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      worker.current?.terminate();
    };
  }, []);

  function fail() {
    worker.current?.terminate();
    setBusy(false);
    setError(t('loginDialog.errorKeyLoginFailed'));
  }

  function finish(key: string | null) {
    if (!active.current) return;
    worker.current?.terminate();
    if (!key) return fail();
    try {
      onImport(key);
    } catch {
      fail();
    }
  }

  async function submit(input: string, passphrase?: string) {
    setBusy(true);
    setError('');
    try {
      if (!input.startsWith('ncryptsec1')) {
        const { normalizeLoginKey } = await import('@/lib/loginKey');
        if (active.current) finish(normalizeLoginKey(input));
        return;
      }
      const task = new Worker(new URL('../../lib/loginKey.worker.ts', import.meta.url), { type: 'module' });
      worker.current = task;
      task.onmessage = ({ data }) => finish(data);
      task.onerror = fail;
      task.postMessage({ value: input, password: passphrase });
    } catch {
      fail();
    }
  }

  async function readFile(file: File) {
    if (file.size > 4096) return fail();
    setBusy(true);
    try {
      const key = (await file.text()).trim();
      if (!active.current) return;
      setValue(key);
      setPassword('');
      setError('');
      if (key.startsWith('ncryptsec1')) setBusy(false);
      else await submit(key);
    } catch {
      setError(t('loginDialog.errorFileReadFailed'));
      setBusy(false);
    }
  }

  return (
    <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault();
      if (!busy && !disabled) void submit(value.trim(), password);
    }}>
      <label className="block text-sm font-medium" htmlFor="nsec">{t('loginDialog.nsecLabel')}</label>
      <Input id="nsec" type="password" autoComplete="off" disabled={busy} value={value}
        placeholder="nsec1…, ncryptsec1…, hex" onChange={(event) => {
          setValue(event.target.value);
          setPassword('');
          setError('');
        }} />
      {encrypted && (
        <div className="space-y-2">
          <label className="text-sm font-medium" htmlFor="keyPassword">{t('loginDialog.keyPassword')}</label>
          <Input id="keyPassword" type="password" autoComplete="off" disabled={busy} value={password}
            onChange={(event) => { setPassword(event.target.value); setError(''); }} />
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-full rounded-full" disabled={busy || disabled || !value.trim() || (encrypted && !password)}>
        {busy ? t('loginDialog.verifying') : t('loginDialog.keyLoginButton')}
      </Button>
      <input type="file" accept=".txt" className="hidden" ref={fileInput} disabled={busy || disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void readFile(file);
        }} />
      <Button className="w-full" disabled={disabled || busy} onClick={() => fileInput.current?.click()} type="button" variant="outline">
        <UploadSimple className="mr-2 h-4 w-4" />
        {t('loginDialog.uploadKeyFile')}
      </Button>
    </form>
  );
}
